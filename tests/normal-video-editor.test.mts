import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile, mkdir, mkdtemp, rm } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { resolve, join } from "node:path";
import { JSDOM } from "jsdom";
import { transpileModule, JsxEmit, ModuleKind, ScriptTarget } from "typescript";
import { act, createElement } from "react";
import { DEFAULT_SETTINGS, type SiteSettings } from "../lib/site-settings.ts";

test("Playback Condition maps each new condition to an uploaded video and saves independently of the library", async () => {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: "http://localhost" });
  const requests: SiteSettings[] = [];
  let failNextSave = false, holdNextSave = false;
  let releaseSave: (() => void) | undefined;
  const first = { ...DEFAULT_SETTINGS.video!, name: "snow.mp4", url: "/api/media/00000000-0000-4000-8000-000000000099.mp4" };
  const second = { ...first, name: "rain.mp4", url: "https://example.com/rain.mp4" };
  const nativeSetTimeout = globalThis.setTimeout, nativeClearTimeout = globalThis.clearTimeout;
  let clock = 0, nextTimer = 0;
  const noticeTimers = new Map<number, { callback: () => void; due: number }>();
  const globals = { window: dom.window, document: dom.window.document, navigator: dom.window.navigator,
    HTMLElement: dom.window.HTMLElement, Event: dom.window.Event, IS_REACT_ACT_ENVIRONMENT: true,
    setTimeout: (callback: () => void, delay?: number) => {
      if (delay !== 10_000) return nativeSetTimeout(callback, delay);
      const id = --nextTimer; noticeTimers.set(id, { callback, due: clock + delay }); return id;
    },
    clearTimeout: (timer: ReturnType<typeof setTimeout> | number) => {
      if (typeof timer === "number" && noticeTimers.delete(timer)) return;
      nativeClearTimeout(timer);
    },
    fetch: async (url: string, init: RequestInit) => {
      if (url === "/api/admin/verify-password") return Response.json({ verified: true });
      if (url === "/api/admin/videos") {
        assert.equal(init.method, "DELETE");
        assert.equal(JSON.parse(String(init.body)).url, first.url);
        return Response.json({ snapshot: { settings: requests.at(-1)!, version: requests.length + 1, updatedAt: new Date().toISOString() }, videos: [second] });
      }
      assert.equal(url, "/api/admin/settings");
      const { settings } = JSON.parse(String(init.body)) as { settings: SiteSettings };
      requests.push(settings);
      if (failNextSave) {
        failNextSave = false;
        return Response.json({ error: "자동 저장 실패" }, { status: 500 });
      }
      if (holdNextSave) {
        holdNextSave = false;
        await new Promise<void>(resolve => { releaseSave = resolve; });
      }
      return Response.json({ settings, version: requests.length, updatedAt: new Date().toISOString() });
    } };
  const previous = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, value });
  dom.window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  await mkdir("work", { recursive: true });
  const directory = await mkdtemp(resolve("work/normal-editor-test-"));
  const { createRoot } = await import("react-dom/client");
  const root = createRoot(dom.window.document.getElementById("root")!);
  try {
    // Keep unrelated account, upload, and preview surfaces outside this editor test.
    await writeFile(join(directory, "stub.mjs"), `
      import { createElement } from "react";
      let readySlots = 0;
      let normalCallbacks;
      export function normalUploadStarted(name) { normalCallbacks.onActivity({ name, phase: "uploading" }); }
      export function normalUploadCompleted(video) { normalCallbacks.onComplete(video); }
      const dayId = hour => "00000000-0000-4000-8000-" + String(hour + 1).padStart(12, "0");
      const dayVideo = hour => ({ url: "/api/media/" + dayId(hour) + ".mp4", name: "hour-" + hour + ".mp4", mime: "video/mp4", size: 1 });
      export default function Stub(props) {
        if (props.onDelete && props.video) return createElement("button", { type: "button", "aria-label": "Confirm video delete",
          onClick: () => props.onDelete(props.video, "test-password") }, "Confirm video delete");
        if (props.onSchedule) return createElement("div", null,
          createElement("button", { type: "button", "aria-label": "Upload day file",
            onClick: () => props.onUploaded(dayVideo(readySlots), readySlots) }, "Upload day file"),
          createElement("button", { type: "button", "aria-label": "Ready day slot",
          onClick: () => {
            props.onUploaded(dayVideo(readySlots), readySlots); readySlots++;
            props.onState({ workerOnline: true, slots: Array.from({ length: 24 }, (_, hour) => {
              const asset = hour < readySlots ? { id: dayId(hour), hour, state: "ready", video: dayVideo(hour), progress: 100,
                width: 160, height: 90, duration: 3600, fps: "1", audio: "none", error: null } : null;
              return { hour, asset, versions: asset ? [asset] : [] };
            }) });
            props.onSchedule(Array.from({ length: 24 }, (_, hour) => hour < readySlots ? dayId(hour) : null));
          } }, "Ready day slot"));
        return null;
      }
      export function useCurrentKoreanHour() { return { hour: 12, synced: true, now: Date.now }; }
      export function useFavicon() {}
      export function useAdminScrollbar() {}
      export function useVideoUploads(initial, onComplete, onCancelled, scope, onActivity) {
        normalCallbacks = { onComplete, onActivity };
        return { jobs: [], uploading: false, pendingStopIds: [], forgetVideo() {} };
      }
      export function usePlaybackWeather() { return { weather: null, status: "error" }; }
    `);
    for (const name of ["password-delete-button", "normal-playback-conditions", "panel"]) {
      const source = await readFile(`app/admin/${name}.tsx`, "utf8");
      const { outputText } = transpileModule(source, { fileName: `${name}.tsx`, compilerOptions: {
        jsx: JsxEmit.ReactJSX, module: ModuleKind.ESNext, target: ScriptTarget.ES2022,
      } });
      await writeFile(join(directory, `${name}.mjs`), outputText.replace(/from "([^"]+)"/g, (match, specifier: string) => {
        if (specifier.startsWith("@/lib/")) return `from ${JSON.stringify(pathToFileURL(resolve(specifier.slice(2) + (specifier.endsWith(".ts") ? "" : ".ts"))).href)}`;
        if (specifier === "./normal-playback-conditions") return 'from "./normal-playback-conditions.mjs"';
        if (specifier === "./password-delete-button") return 'from "./password-delete-button.mjs"';
        if (specifier.startsWith(".")) return 'from "./stub.mjs"';
        return match;
      }));
    }
    const { default: Panel } = await import(pathToFileURL(join(directory, "panel.mjs")).href);
    const uploadEvents = await import(pathToFileURL(join(directory, "stub.mjs")).href);
    await act(async () => root.render(createElement(Panel, {
      initialSnapshot: { settings: { ...structuredClone(DEFAULT_SETTINGS), video: null, playbackSources: { normal: true, day: false } }, version: 0, updatedAt: null },
      initialVideos: [first, second], initialUploads: [], initialWeather: null, initialWeatherApiStatus: {}, username: "test",
      initialDayState: { slots: Array.from({ length: 24 }, (_, hour) => ({ hour, asset: null, versions: [] })), workerOnline: false },
    })));
    const input = (label: string) => dom.window.document.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
    const button = (label: string) => dom.window.document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
    const videoFeedback = () => dom.window.document.querySelector('section[aria-labelledby="video-heading"]')!
      .querySelectorAll(":scope > .admin-notice, :scope > .admin-error");
    const advance = async (milliseconds: number) => act(async () => {
      clock += milliseconds;
      for (const [id, timer] of noticeTimers) if (timer.due <= clock) { noticeTimers.delete(id); timer.callback(); }
    });
    const choose = async (label: string, value: string) => act(async () => {
      const select = dom.window.document.querySelector<HTMLSelectElement>(`select[aria-label="${label}"]`)!;
      select.value = value; select.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
    });
    await act(async () => uploadEvents.normalUploadStarted(first.name));
    assert.equal(videoFeedback()[0].textContent, "snow.mp4 — Uploading…");
    await act(async () => uploadEvents.normalUploadCompleted(first));
    assert.equal(videoFeedback()[0].textContent, "snow.mp4 — Upload complete.");
    assert.equal(dom.window.document.querySelector('input[aria-label="Select snow.mp4"]'), null);
    assert.equal(dom.window.document.querySelector('input[aria-label="Normal 재생"]'), null);
    assert.equal(dom.window.document.querySelector('input[aria-label="24/7 재생"]'), null);
    assert.equal(dom.window.document.querySelector<HTMLSelectElement>('select[aria-label="Always 재생 소스"]')!.value, "normal");
    assert.equal(dom.window.document.querySelector('select[aria-label="조건 1 Normal 영상"]')!.closest("form")!.getAttribute("aria-label"), "날씨 조건 설정");
    await choose("조건 1 Normal 영상", first.url);
    await act(async () => button("Add condition").click());
    const playbackStatus = () => dom.window.document.querySelector(".playback-status")!.textContent!;
    const saveFeedback = () => dom.window.document.querySelector(".playback-save-feedback")?.textContent ?? "";
    assert.match(playbackStatus(), /눈이 내릴 때 snow.mp4가 재생됩니다.*기온이 10°C 이하일 때 재생할 영상을 선택해주세요/);
    assert.match(saveFeedback(), /변경된 사항을 Apply버튼을 눌러 적용합니다\./);
    assert.doesNotMatch(playbackStatus(), /미적용/);
    await choose("조건 2 종류", "precipitation");
    await choose("조건 2 날씨", "rain");
    const submit = async () => act(async () => dom.window.document.querySelector('form[aria-label="날씨 조건 설정"]')!
      .dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true })));
    await submit();
    assert.equal(requests.length, 0, "Each condition needs its own video selection");
    assert.match(dom.window.document.querySelector('[role="alert"]')!.textContent!, /재생할 영상/);
    await choose("조건 2 Normal 영상", second.url);
    await act(async () => input("Loop rain.mp4").click());
    assert.equal(button("Apply normal"), null);
    assert.equal(button("Apply videos"), null);
    const waitForAutoSave = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 400)); });
    await waitForAutoSave();
    assert.equal(requests.length, 1);
    assert.equal(requests[0].normalVideoLoops[second.url], false);
    assert.equal(requests[0].normalPlaybackConditions, null, "Automatic library saves must not publish condition drafts");
    assert.equal(videoFeedback().length, 0, "Loop saves have no generic saving or saved messages");
    await submit();
    assert.equal(requests.length, 2);
    assert.deepEqual(requests[1].normalPlaybackConditions, [
      { rule: { type: "precipitation", value: "snow" }, video: first },
      { rule: { type: "precipitation", value: "rain" }, video: second },
    ]);
    assert.equal(button("Apply conditions").disabled, true);

    await choose("조건 1 종류", "temperature");
    await act(async () => {
      const temperature = input("조건 1 기준 온도");
      Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value")!.set!.call(temperature, "");
      temperature.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
    });
    await submit();
    assert.equal(requests.length, 2, "Empty temperatures must not silently reuse an old value");
    assert.match(dom.window.document.querySelector('[role="alert"]')!.textContent!, /기준 온도/);
    await act(async () => button("Delete condition 1").click());
    const deletionPassword = dom.window.document.querySelector<HTMLInputElement>('dialog input[type="password"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value")!.set!.call(deletionPassword, "delete-password");
      deletionPassword.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
    });
    await act(async () => dom.window.document.querySelector("dialog form")!.dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true })));
    await submit();
    assert.deepEqual(requests[2].normalPlaybackConditions, [{ rule: { type: "precipitation", value: "rain" }, video: second }]);
    await act(async () => input("Conditional").click());
    await choose("Normal 영상 선택", first.url);
    assert.match(playbackStatus(), /snow.mp4가 항상 재생됩니다/);
    assert.match(saveFeedback(), /변경된 사항을 Apply버튼을 눌러 적용합니다\./);
    await submit();
    assert.equal(requests[3].weatherEnabled, false);
    assert.deepEqual(requests[3].video, first);
    assert.match(playbackStatus(), /snow.mp4가 항상 재생됩니다/);
    assert.match(saveFeedback(), /저장됨 · 메인 페이지에 10초 안에 반영됩니다/);
    assert.doesNotMatch(playbackStatus(), /저장됨/);
    await act(async () => input("Conditional").click());
    assert.equal(dom.window.document.querySelector<HTMLSelectElement>('select[aria-label="조건 1 Normal 영상"]')!.value, second.url,
      "Switching Condition off and back on preserves condition/video pairs");
    const normalSelect = () => dom.window.document.querySelector<HTMLSelectElement>('select[aria-label="Normal 영상 선택"]')!;
    assert.equal(normalSelect().disabled, false);
    await choose("Normal 영상 선택", second.url);
    await choose("Always 재생 소스", "day");
    assert.equal(normalSelect().disabled, true, "Choosing 24/7 disables the Normal video picker");
    assert.equal(normalSelect().value, second.url, "Changing the source preserves the Normal video choice");
    assert.equal(dom.window.document.querySelector<HTMLSelectElement>('select[aria-label="조건 1 Normal 영상"]')!.value, second.url,
      "Condition/video pairs remain editable with either default source");
    await submit();
    assert.equal(requests[4].defaultPlaybackSource, "day");
    assert.deepEqual(requests[4].video, second);
    await choose("Always 재생 소스", "normal");
    assert.equal(normalSelect().disabled, false);
    assert.equal(normalSelect().value, second.url);
    await submit();
    assert.equal(requests[5].defaultPlaybackSource, "normal");
    assert.deepEqual(requests[5].video, second);
    assert.equal(dom.window.document.querySelector('select[aria-label="Always 재생 소스"] option[value="none"]'), null);
    await act(async () => input("Conditional").click());
    await act(async () => input("Always").click());
    assert.match(playbackStatus(), /Always\/Conditional 을 선택하고 재생할 영상을 선택할 수 있습니다.*재생할 영상이 없습니다/);
    assert.equal(normalSelect().disabled, true, "Unchecking Always disables the Normal picker");
    assert.equal(dom.window.document.querySelector<HTMLSelectElement>('select[aria-label="Always 재생 소스"]')!.disabled, true);
    await act(async () => button("Apply conditions").click());
    assert.equal(requests[6].alwaysEnabled, false);
    assert.equal(requests[6].defaultPlaybackSource, "normal");
    assert.deepEqual(requests[6].video, second, "Unchecking Always preserves the chosen video");
    await act(async () => input("Always").click());
    assert.equal(normalSelect().disabled, false);
    assert.equal(normalSelect().value, second.url);
    await submit();
    assert.equal(requests[7].alwaysEnabled, true);
    await act(async () => input("Conditional").click());
    await choose("조건 1 Normal 영상", "");
    await choose("조건 1 재생 소스", "day");
    const conditionVideo = () => dom.window.document.querySelector<HTMLSelectElement>('select[aria-label="조건 1 Normal 영상"]')!;
    assert.equal(conditionVideo().disabled, true);
    await act(async () => button("Apply conditions").click());
    assert.deepEqual(requests[8].normalPlaybackConditions, [
      { rule: { type: "precipitation", value: "rain" }, source: "day", video: null },
    ], "24/7 conditions save without choosing a Normal file");
    await choose("조건 1 재생 소스", "normal");
    assert.equal(conditionVideo().disabled, false);
    await submit();
    assert.equal(requests.length, 9, "Normal conditions still require a file");
    await choose("조건 1 Normal 영상", second.url);
    await submit();
    assert.equal(requests[9].normalPlaybackConditions![0].source, "normal");
    assert.deepEqual(requests[9].normalPlaybackConditions![0].video, second);
    const weatherOptions = dom.window.document.querySelector<HTMLSelectElement>('select[aria-label="조건 1 날씨"]')!;
    assert.deepEqual(Array.from(weatherOptions.options, option => option.textContent), ["눈", "비", "눈,비", "맑음", "구름"]);
    await choose("조건 1 날씨", "clear");
    const clearDescription = dom.window.document.querySelector(".playback-status-sentences p")!;
    assert.equal(clearDescription.textContent, "날씨가 맑을 때 rain.mp4가 재생됩니다.");
    assert.deepEqual(Array.from(clearDescription.querySelectorAll(".playback-status-change"), span => span.textContent), ["날씨", "맑을", "rain.mp4"]);
    await submit();
    assert.equal(requests[10].normalPlaybackConditions![0].rule.value, "clear");
    await choose("조건 1 날씨", "cloudy");
    await submit();
    assert.equal(requests[11].normalPlaybackConditions![0].rule.value, "cloudy");
    failNextSave = true;
    await act(async () => input("Loop rain.mp4").click());
    await waitForAutoSave();
    assert.match(dom.window.document.querySelector('[role="alert"]')!.textContent!, /자동 저장 실패/);
    assert.equal(videoFeedback().length, 1);
    await advance(10_000);
    assert.equal(videoFeedback().length, 0, "Error notices also expire after ten seconds");
    assert.ok(button("영상 변경 다시 저장"), "Retry stays available after the error message expires");
    const failedRequests = requests.length;
    await waitForAutoSave();
    assert.equal(requests.length, failedRequests, "Failed autosaves wait for retry or another change");
    await act(async () => button("영상 변경 다시 저장").click());
    await waitForAutoSave();
    assert.equal(requests.length, failedRequests + 1);
    assert.equal(requests.at(-1)!.normalVideoLoops[second.url], true);

    await choose("조건 1 종류", "temperature");
    await act(async () => {
      const temperature = input("조건 1 기준 온도");
      Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value")!.set!.call(temperature, "");
      temperature.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
    });
    await act(async () => button("Upload day file").click());
    assert.equal(videoFeedback()[0].textContent, "hour-0.mp4 — Uploading…");
    await waitForAutoSave();
    assert.equal(requests.at(-1)!.daySchedule[0], null, "File transfer alone must not publish an unfinished HLS asset");
    assert.doesNotMatch(videoFeedback()[0].textContent!, /Upload complete/);
    await act(async () => button("Ready day slot").click());
    assert.equal(videoFeedback()[0].textContent, "hour-0.mp4 — Uploading…", "HLS readiness alone is not upload completion");
    await waitForAutoSave();
    assert.equal(requests.at(-1)!.daySchedule[0], "00000000-0000-4000-8000-000000000001");
    assert.equal(requests.at(-1)!.normalPlaybackConditions![0].rule.value, "cloudy", "Ready slots save without publishing invalid conditional drafts");
    assert.equal(videoFeedback()[0].textContent, "hour-0.mp4 — Upload complete.");
    holdNextSave = true;
    await act(async () => input("Loop rain.mp4").click());
    await waitForAutoSave();
    assert.ok(releaseSave, "The previous video save is still in flight");
    assert.equal(videoFeedback().length, 0, "A settings save must not show an upload or saving message");
    assert.equal(requests.at(-1)!.daySchedule[1], null);
    await act(async () => button("Ready day slot").click());
    assert.equal(videoFeedback()[0].textContent, "hour-1.mp4 — Uploading…");
    await act(async () => releaseSave!());
    assert.equal(videoFeedback()[0].textContent, "hour-1.mp4 — Uploading…", "An older save cannot complete a newer upload");
    await waitForAutoSave();
    assert.equal(requests.at(-1)!.daySchedule[1], "00000000-0000-4000-8000-000000000002",
      "Slots finishing during a save must be preserved and automatically saved next");
    assert.equal(videoFeedback().length, 1);
    const oldTimer = [...noticeTimers.values()][0].callback;
    await advance(9000);
    await act(async () => button("Delete snow.mp4").click());
    await act(async () => button("Confirm video delete").click());
    assert.equal(videoFeedback().length, 1);
    assert.equal(videoFeedback()[0].textContent, "snow.mp4 — Deleted.");
    await act(async () => oldTimer());
    assert.equal(videoFeedback().length, 1, "A stale timer cannot hide a newer notice");
    await advance(1000);
    assert.equal(videoFeedback().length, 1, "Each new notice receives its own ten seconds");
    await act(async () => button("Ready day slot").click());
    await waitForAutoSave();
    assert.equal(videoFeedback().length, 1, "A 24/7 save replaces Normal deletion feedback");
    assert.equal(videoFeedback()[0].textContent, "hour-2.mp4 — Upload complete.");
    await advance(9999);
    assert.equal(videoFeedback().length, 1);
    await advance(1);
    assert.equal(videoFeedback().length, 0);
  } finally {
    await act(async () => root.unmount());
    dom.window.close(); await rm(directory, { recursive: true, force: true });
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});
