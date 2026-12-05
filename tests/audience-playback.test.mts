import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile, mkdir, mkdtemp, rm } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { resolve, join } from "node:path";
import { JSDOM } from "jsdom";
import { transpileModule, JsxEmit, ModuleKind, ScriptTarget } from "typescript";
import { act, createElement } from "react";
import { DEFAULT_ENTRY_TEXTS, DEFAULT_SETTINGS, type EntryText } from "../lib/site-settings.ts";
import { MAX_AGE_MS, type WeatherState } from "../lib/seoul-weather.ts";

test("audience follows the configured text sequence, starts sound on the final click, and retains permission across media changes", async () => {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    url: "http://localhost", pretendToBeVisual: true,
  });
  const globals = { window: dom.window, document: dom.window.document, navigator: dom.window.navigator,
    HTMLElement: dom.window.HTMLElement, Event: dom.window.Event, IS_REACT_ACT_ENVIRONMENT: true,
    ResizeObserver: class {
      callback: (entries: { contentRect: { width: number } }[]) => void;
      constructor(callback: (entries: { contentRect: { width: number } }[]) => void) { this.callback = callback; }
      observe() { this.callback([{ contentRect: { width: 960 } }]); }
      disconnect() {}
    } };
  const previous = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, value });
  let plays = 0, withinClick = false, playedInClick = false, block = false;
  const media = dom.window.HTMLMediaElement.prototype;
  const endedVideos = new WeakSet<object>();
  Object.defineProperty(media, "ended", { configurable: true, get() { return endedVideos.has(this); } });
  Object.defineProperty(media, "duration", { configurable: true, get: () => 120 });
  Object.defineProperty(media, "readyState", { configurable: true, get: () => 4 });
  media.canPlayType = () => "probably";
  media.load = function () { endedVideos.delete(this); this.currentTime = 0; this.dispatchEvent(new dom.window.Event("emptied")); };
  media.pause = function () { this.dispatchEvent(new dom.window.Event("pause")); };
  media.play = function () {
    plays++; playedInClick ||= withinClick;
    if (block) return Promise.reject(Object.assign(new Error("Sound blocked"), { name: "NotAllowedError" }));
    if (endedVideos.has(this)) { this.currentTime = 0; endedVideos.delete(this); }
    this.dispatchEvent(new dom.window.Event("playing"));
    return Promise.resolve();
  };
  await mkdir("work", { recursive: true });
  const directory = await mkdtemp(resolve("work/audience-test-"));
  const { createRoot } = await import("react-dom/client");
  const root = createRoot(dom.window.document.getElementById("root")!);
  try {
    for (const name of ["audience-playback", "normal-video", "hls-video"]) {
      const source = (await readFile(`app/${name}.tsx`, "utf8")).replace('"./audience-playback"', '"./audience-playback.mjs"');
      const { outputText } = transpileModule(source, { fileName: `${name}.tsx`, compilerOptions: {
        jsx: JsxEmit.ReactJSX, module: ModuleKind.ESNext, target: ScriptTarget.ES2022,
      } });
      await writeFile(join(directory, `${name}.mjs`), outputText);
    }
    const previewSource = (await readFile("app/admin/browser-preview.tsx", "utf8"))
      .replace('"@/lib/site-settings.ts"', JSON.stringify(pathToFileURL(resolve("lib/site-settings.ts")).href))
      .replace('"@/lib/favicon-protocol"', JSON.stringify(pathToFileURL(resolve("lib/favicon-protocol.ts")).href))
      .replace('"@/lib/landing-weather"', JSON.stringify(pathToFileURL(resolve("lib/landing-weather.ts")).href))
      .replace('"next/image"', '"./preview-stub.mjs"')
      .replace('"./day-preview"', '"./preview-stub.mjs"')
      .replace('"../normal-video"', '"./normal-video.mjs"')
      .replace('"../audience-playback"', '"./audience-playback.mjs"');
    await writeFile(join(directory, "preview-stub.mjs"), 'export default function Stub() { return null; }');
    await writeFile(join(directory, "browser-preview.mjs"), transpileModule(previewSource, { fileName: "browser-preview.tsx", compilerOptions: {
      jsx: JsxEmit.ReactJSX, module: ModuleKind.ESNext, target: ScriptTarget.ES2022,
    } }).outputText);
    const { default: BrowserPreview } = await import(pathToFileURL(join(directory, "browser-preview.mjs")).href);
    const { default: Audience } = await import(pathToFileURL(join(directory, "audience-playback.mjs")).href);
    const { default: Normal } = await import(pathToFileURL(join(directory, "normal-video.mjs")).href);
    const { default: Hls } = await import(pathToFileURL(join(directory, "hls-video.mjs")).href);
    const renderNormal = (src: string) => root.render(createElement(Audience, { texts: DEFAULT_ENTRY_TEXTS }, createElement(Normal, { src, label: "Normal" })));
    const button = () => dom.window.document.querySelector("button")!;
    const click = async () => act(async () => { withinClick = true; button().click(); withinClick = false; });
    await act(async () => renderNormal("/first.mp4"));
    const video = dom.window.document.querySelector("video")!;
    assert.equal(button().textContent, "text 1");
    assert.equal(plays, 0);
    await act(async () => {
      video.dispatchEvent(new dom.window.Event("canplay"));
      dom.window.dispatchEvent(new dom.window.Event("pointerdown"));
      dom.window.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: " " }));
    });
    assert.equal(plays, 0, "Canplay and unrelated input must not skip the entry");
    await click();
    assert.equal(button().textContent, "text 2");
    assert.equal(plays, 0, "The first click must not start audio");
    await click();
    assert.ok(playedInClick, "Play must be invoked synchronously in the second click");
    assert.ok(plays > 0);
    assert.equal(video.muted, false);
    assert.equal(video.volume, 1);
    assert.equal(video.controls, false);
    assert.equal(video.tabIndex, -1);
    assert.equal(video.dataset.playing, "true");
    assert.equal(dom.window.document.querySelector("button"), null);
    await act(async () => renderNormal("/replacement.mp4"));
    assert.equal(dom.window.document.querySelector("video"), video);
    assert.equal(video.muted, false);
    await act(async () => root.render(createElement(Audience, { texts: DEFAULT_ENTRY_TEXTS }, createElement(Hls, { src: "/hour-14.m3u8", enabled: true, label: "24/7", getPosition: () => 42 }))));
    assert.equal(dom.window.document.querySelector("video"), video, "Normal and HLS must share the unlocked element");
    await act(async () => video.dispatchEvent(new dom.window.Event("loadedmetadata")));
    assert.equal(video.currentTime, 42);
    assert.equal(video.loop, false);
    assert.equal(video.muted, false);
    assert.equal(dom.window.document.querySelector("button"), null);
    const beforePause = plays;
    await act(async () => video.pause());
    assert.ok(plays > beforePause, "Visible playback automatically resumes after a pause");
    // A browser that blocks a later source must offer a direct click to retry sound.
    block = true;
    await act(async () => video.dispatchEvent(new dom.window.Event("canplay")));
    assert.equal(button().textContent, "text 2");
    const blockedPlays = plays;
    await act(async () => video.dispatchEvent(new dom.window.Event("canplay")));
    assert.equal(plays, blockedPlays, "Blocked playback waits for another explicit click");
    block = false;
    await click();
    assert.equal(dom.window.document.querySelector("button"), null);
    // The saved sequence determines exactly how many clicks are needed.
    for (const count of [1, 3, 5]) {
      const texts: EntryText[] = Array.from({ length: count }, (_, index) => ({ content: `안내 ${index + 1}\n다음으로`, fontSize: 24 + index * 8 }));
      await act(async () => root.render(null));
      const before: number = plays;
      await act(async () => root.render(createElement(Audience, { texts }, createElement(Normal, { src: "/configured.mp4", label: "Configured" }))));
      for (const [index, text] of texts.entries()) {
        assert.equal(button().textContent, text.content);
        assert.equal(button().style.fontSize, `${text.fontSize}px`);
        assert.equal(plays, before, "Only the last click can start playback");
        await click();
        if (index < count - 1) assert.ok(button());
      }
      assert.equal(dom.window.document.querySelector("button"), null);
      assert.ok(plays > before);
    }
    // With no texts, video starts muted and a full-surface click/tap enables sound.
    await act(async () => root.render(null));
    const formatted: EntryText[] = [{ content: "강조 다음 줄", fontSize: 32, spans: [
      { text: "강조", bold: true, italic: true, underline: true, color: "#cc3300" }, { text: " 다음 줄" },
    ] }];
    await act(async () => root.render(createElement(Audience, { texts: formatted })));
    assert.equal(button().textContent, "강조 다음 줄");
    const marked = button().querySelector("span")!;
    assert.equal(marked.style.fontWeight, "700"); assert.equal(marked.style.fontStyle, "italic");
    assert.equal(marked.style.textDecoration, "underline"); assert.equal(marked.style.color, "rgb(204, 51, 0)");
    assert.equal(button().querySelectorAll("span")[1].getAttribute("style"), null);
    await click();
    await act(async () => root.render(null));
    const beforeEmpty: number = plays;
    await act(async () => root.render(createElement(Audience, { texts: [] }, createElement(Normal, { src: "/empty-sequence.mp4", label: "No text" }))));
    assert.ok(plays > beforeEmpty, "Empty sequences autoplay muted");
    const emptyVideo = dom.window.document.querySelector("video")!;
    assert.equal(emptyVideo.muted, true);
    assert.equal(dom.window.document.querySelector(".audience-entry-text"), null);
    const surface = () => dom.window.document.querySelector<HTMLButtonElement>(".audience-entry-surface")!;
    assert.equal(surface().textContent, "");
    playedInClick = false;
    await click();
    assert.equal(emptyVideo.muted, false);
    assert.ok(playedInClick, "Surface activation requests sound during the click/tap");
    assert.equal(surface(), null);
    // Switching to zero texts before entry also starts muted without a reload.
    await act(async () => root.render(null));
    await act(async () => renderNormal("/changing-sequence.mp4"));
    await act(async () => root.render(createElement(Audience, { texts: [] }, createElement(Normal, { src: "/changing-sequence.mp4", label: "Changing" }))));
    assert.equal(dom.window.document.querySelector("video")!.muted, true);
    assert.ok(surface());
    block = true;
    await click();
    assert.ok(surface(), "A denied sound request keeps the surface available for another tap");
    const beforeRetry: number = plays;
    await act(async () => dom.window.document.querySelector("video")!.dispatchEvent(new dom.window.Event("canplay")));
    assert.equal(plays, beforeRetry);
    block = false;
    await click();
    assert.equal(surface(), null);
    // Normal Loop can change without resetting the playhead. Completion survives input and source remounts.
    await act(async () => root.render(null));
    const renderOnce = (loop: boolean, src = "/once.mp4") => root.render(createElement(Audience, { texts: [] }, createElement(Normal, { src, loop, label: "One shot" })));
    await act(async () => renderOnce(true));
    await click();
    const once = dom.window.document.querySelector("video")!;
    once.currentTime = 35;
    await act(async () => renderOnce(false));
    assert.equal(once.loop, false);
    assert.equal(once.currentTime, 35, "Changing Loop must not reload the source");
    const beforeEnd: number = plays;
    await act(async () => {
      once.currentTime = 120;
      once.dispatchEvent(new dom.window.Event("pause"));
      endedVideos.add(once);
      once.dispatchEvent(new dom.window.Event("ended"));
    });
    assert.equal(once.dataset.held, "true");
    assert.equal(once.currentTime, 120);
    assert.equal(plays, beforeEnd, "The final pause must not trigger the resume handler");
    await act(async () => {
      dom.window.dispatchEvent(new dom.window.Event("pointerdown"));
      dom.window.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: " " }));
      dom.window.dispatchEvent(new dom.window.Event("online"));
      dom.window.document.dispatchEvent(new dom.window.Event("visibilitychange"));
      once.dispatchEvent(new dom.window.Event("canplay"));
    });
    assert.equal(plays, beforeEnd, "Input, reconnection and visibility changes must not restart a completed video");
    assert.equal(once.dataset.held, "true");
    await act(async () => renderOnce(true));
    assert.equal(plays, beforeEnd, "Enabling Loop after completion still requires a refresh to replay");
    await act(async () => root.render(createElement(Audience, { texts: [] }, null)));
    await act(async () => renderOnce(false));
    await act(async () => once.dispatchEvent(new dom.window.Event("loadedmetadata")));
    assert.equal(dom.window.document.querySelector("video"), once);
    assert.equal(once.currentTime, 120, "Returning from another playback source restores the final frame");
    assert.equal(once.dataset.held, "true");
    assert.equal(plays, beforeEnd);
    await act(async () => renderOnce(false, "/different.mp4"));
    assert.ok(plays > beforeEnd, "A different selected video is allowed to play");
    await act(async () => root.render(null));
    const beforeReload: number = plays;
    await act(async () => renderOnce(false));
    assert.ok(plays > beforeReload, "A fresh page/session can play the one-shot video again");
    // New visits restart the entry; administrator previews remain muted and ungated.
    await act(async () => root.render(null));
    await act(async () => renderNormal("/new-visit.mp4"));
    assert.equal(button().textContent, "text 1");
    await act(async () => root.render(createElement(Normal, { src: "/preview.mp4", label: "Preview" })));
    assert.equal(dom.window.document.querySelector("video")!.muted, true);
    assert.equal(dom.window.document.querySelector("button"), null);
    const previewSettings = { ...structuredClone(DEFAULT_SETTINGS), landingPageEnabled: false, weatherEnabled: false, playbackSources: { normal: true, day: false },
      entryTexts: [{ content: "Preview first", fontSize: 48 }, { content: "Preview last", fontSize: 72 }] };
    const renderPreview = (weather: WeatherState | null = null) => root.render(createElement(BrowserPreview, { settings: previewSettings, weather,
      onVideoReady: () => {}, onVideoError: () => {} }));
    const entryButton = () => dom.window.document.querySelector<HTMLButtonElement>(".browser-page-preview .audience-entry-text")!;
    await act(async () => renderPreview());
    assert.equal(entryButton().textContent, "Preview first");
    assert.equal(entryButton().style.fontSize, "48px");
    const previewPlays: number = plays;
    await act(async () => entryButton().click());
    assert.equal(entryButton().textContent, "Preview last");
    assert.equal(plays, previewPlays);
    await act(async () => entryButton().click());
    assert.equal(entryButton(), null);
    assert.ok(plays > previewPlays);
    assert.equal(dom.window.document.querySelector("video")!.muted, true, "Interactive admin previews start muted");
    const soundButton = () => dom.window.document.querySelector<HTMLButtonElement>('button[aria-label="Preview sound"]')!;
    const previewVideo = dom.window.document.querySelector("video")!;
    assert.equal(soundButton().textContent, "Sound On");
    assert.equal(soundButton().getAttribute("aria-pressed"), "false");
    await act(async () => soundButton().click());
    assert.equal(soundButton().textContent, "Sound Off");
    assert.equal(soundButton().getAttribute("aria-pressed"), "true");
    assert.equal(previewVideo.muted, false);
    assert.equal(dom.window.document.querySelector("video"), previewVideo, "Sound toggle must not reset playback");
    await act(async () => soundButton().click());
    assert.equal(previewVideo.muted, true);
    await act(async () => dom.window.document.querySelector<HTMLButtonElement>('button[aria-label="Refresh preview"]')!.click());
    assert.equal(entryButton().textContent, "Preview first");
    await act(async () => entryButton().click());
    const beforeSound: number = plays;
    await act(async () => soundButton().click());
    assert.equal(plays, beforeSound, "Sound On must not skip the text sequence");
    assert.equal(entryButton().textContent, "Preview last");
    await act(async () => entryButton().click());
    assert.equal(dom.window.document.querySelector("video")!.muted, false);
    await act(async () => soundButton().click());
    await act(async () => dom.window.document.querySelector<HTMLButtonElement>('button[aria-label="Reload preview"]')!.click());
    assert.equal(entryButton().textContent, "Preview first");
    previewSettings.entryTexts = [{ content: "Edited draft", fontSize: 96 }];
    await act(async () => renderPreview());
    assert.equal(entryButton().textContent, "Edited draft");
    assert.equal(entryButton().style.fontSize, "96px");
    previewSettings.entryTexts = [];
    await act(async () => renderPreview());
    assert.equal(entryButton(), null);
    assert.ok(dom.window.document.querySelector(".browser-page-preview .audience-entry-surface"));
    assert.equal(dom.window.document.querySelector("video")!.muted, true);
    await act(async () => soundButton().click());
    assert.equal(dom.window.document.querySelector("video")!.muted, false, "Sound On works without entry texts");
    await act(async () => dom.window.document.querySelector<HTMLButtonElement>('button[aria-label="Refresh preview"]')!.click());
    assert.equal(soundButton().textContent, "Sound Off", "Refresh preserves the selected sound setting");
    assert.equal(dom.window.document.querySelector("video")!.muted, false);
    await act(async () => soundButton().click());
    block = true;
    await act(async () => soundButton().click());
    assert.equal(soundButton().textContent, "Sound On", "A rejected audible play request restores the muted state");
    assert.equal(dom.window.document.querySelector("video")!.muted, true);
    block = false;
    previewSettings.normalVideoLoops = { [previewSettings.video!.url]: false };
    await act(async () => renderPreview());
    const previewOnce = dom.window.document.querySelector("video")!;
    assert.equal(previewOnce.loop, false);
    const beforePreviewEnd: number = plays;
    await act(async () => {
      previewOnce.currentTime = 120; endedVideos.add(previewOnce);
      previewOnce.dispatchEvent(new dom.window.Event("pause"));
      previewOnce.dispatchEvent(new dom.window.Event("ended"));
    });
    assert.equal(previewOnce.dataset.held, "true");
    assert.equal(plays, beforePreviewEnd);
    await act(async () => dom.window.document.querySelector<HTMLButtonElement>('button[aria-label="Refresh preview"]')!.click());
    assert.ok(plays > beforePreviewEnd, "Preview Refresh restarts one-shot playback");

    const firstSelected = previewSettings.video!;
    const fallback = { ...firstSelected, url: "https://example.com/fallback.mp4", name: "fallback.mp4" };
    previewSettings.normalVideos = [firstSelected, fallback];
    previewSettings.normalVideoConditions = { [firstSelected.url]: { matchMode: "all", rules: [{ type: "precipitation", value: "snow" }] } };
    await act(async () => renderPreview());
    assert.equal(dom.window.document.querySelector("video")!.getAttribute("src"), fallback.url,
      "Preview selects the eligible video rather than the legacy single selection");
    previewSettings.normalVideoConditions[fallback.url] = { matchMode: "any", rules: [{ type: "precipitation", value: "rain" }] };
    await act(async () => renderPreview());
    assert.equal(dom.window.document.querySelector("video")!.getAttribute("src"), null,
      "Preview clears the media when no selected video matches");
    previewSettings.normalVideos = [];
    previewSettings.normalVideoConditions = {};

    previewSettings.normalPlaybackConditions = [
      { rule: { type: "precipitation", value: "snow" }, video: firstSelected },
      { rule: { type: "precipitation", value: "rain" }, video: fallback },
    ];
    previewSettings.weatherEnabled = true;
    const observed = Date.now() - 60_000;
    const currentWeather: WeatherState = { source: "KMA", location: previewSettings.location.name, temperatureC: 10,
      precipitationType: 1, snowing: false, observedAt: new Date(observed).toISOString(), expiresAt: new Date(observed + MAX_AGE_MS).toISOString() };
    await act(async () => renderPreview(currentWeather));
    assert.equal(dom.window.document.querySelector("video")!.getAttribute("src"), fallback.url,
      "Condition-to-video preview plays the rain target despite the old global snow rule");
    await act(async () => renderPreview({ ...currentWeather, precipitationType: 3, snowing: true }));
    assert.equal(dom.window.document.querySelector("video")!.getAttribute("src"), firstSelected.url);
    await act(async () => renderPreview({ ...currentWeather, precipitationType: 0 }));
    assert.equal(dom.window.document.querySelector("video")!.getAttribute("src"), null);
    previewSettings.normalPlaybackConditions[1].source = "day";
    await act(async () => renderPreview(currentWeather));
    assert.equal(dom.window.document.querySelector<HTMLElement>(".browser-page-preview")!.dataset.playbackSource, "day",
      "A matching condition can switch the preview to 24/7");
    assert.equal(dom.window.document.querySelector("video")!.getAttribute("src"), null, "Switching to 24/7 clears the Normal source");
    previewSettings.normalPlaybackConditions[1].source = "normal";
    await act(async () => renderPreview(currentWeather));
    assert.equal(dom.window.document.querySelector("video")!.getAttribute("src"), fallback.url);
    previewSettings.normalPlaybackConditions = null;
    previewSettings.weatherEnabled = false;

    // Landing waits for a click, updates in place, and is not replayed by weather refreshes.
    await act(async () => root.render(null));
    const beforeLanding: number = plays;
    const renderLanding = (landingText: string | undefined, texts = DEFAULT_ENTRY_TEXTS, landingFontSize = 14) => root.render(
      createElement(Audience, { texts, landingText, landingFontSize }, createElement(Normal, { src: "/landing.mp4", label: "Landing" })));
    await act(async () => renderLanding("날씨 정보를 불러오는 중입니다."));
    assert.equal(button().textContent, "날씨 정보를 불러오는 중입니다.");
    assert.equal(button().style.fontSize, "14px");
    assert.equal(plays, beforeLanding);
    await act(async () => renderLanding("지금 서울에는 비가 내립니다.", DEFAULT_ENTRY_TEXTS, 48));
    assert.equal(button().textContent, "지금 서울에는 비가 내립니다.");
    assert.equal(button().style.fontSize, "48px");
    assert.equal(button().style.getPropertyValue("--entry-text-font-size"), "48px");
    await click();
    assert.equal(button().textContent, "text 1");
    await click();
    assert.equal(button().textContent, "text 2");
    await act(async () => renderLanding("지금 서울은 맑습니다."));
    assert.equal(button().textContent, "text 2", "Weather refresh must not restart the entry sequence");
    await click();
    assert.equal(dom.window.document.querySelector(".audience-entry"), null);
    assert.ok(plays > beforeLanding);
    await act(async () => root.render(null));
    const beforeLandingOnly: number = plays;
    await act(async () => renderLanding("지금 서울에는 눈이 내립니다.", []));
    assert.equal(plays, beforeLandingOnly, "Landing also gates playback when Text is empty");
    playedInClick = false;
    await click();
    assert.ok(playedInClick, "Landing-only entry unlocks sound synchronously");
    assert.equal(dom.window.document.querySelector("video")!.muted, false);
    await act(async () => root.render(null));
    await act(async () => renderLanding("날씨 정보를 불러올 수 없습니다."));
    await act(async () => renderLanding(undefined));
    assert.equal(button().textContent, "text 1", "Off removes the weather entry");
    previewSettings.landingPageEnabled = true;
    previewSettings.landingFontSize = 64;
    await act(async () => renderPreview());
    assert.equal(entryButton().style.fontSize, "64px", "Preview uses the landing font setting");
    previewSettings.landingFontSize = 96;
    await act(async () => renderPreview());
    assert.equal(entryButton().style.getPropertyValue("--entry-text-font-size"), "96px", "Draft size changes update Preview immediately");

    const mobileButton = () => dom.window.document.querySelector<HTMLButtonElement>('button[aria-label="Mobile preview"]')!;
    const pcButton = () => dom.window.document.querySelector<HTMLButtonElement>('button[aria-label="PC preview"]')!;
    assert.equal(pcButton().getAttribute("aria-pressed"), "true");
    const pcAspectRatio = dom.window.document.querySelector<HTMLElement>(".browser-preview-frame")!.style.aspectRatio;
    await act(async () => mobileButton().click());
    assert.equal(mobileButton().getAttribute("aria-pressed"), "true");
    assert.equal(pcButton().getAttribute("aria-pressed"), "false");
    assert.equal(dom.window.document.querySelector(".browser-preview-frame"), null);
    assert.equal(dom.window.document.querySelector<HTMLElement>(".mobile-preview-stage")!.style.aspectRatio, pcAspectRatio,
      "PC and Mobile reserve the same preview height for any panel width");
    const screens = () => Array.from(dom.window.document.querySelectorAll<HTMLElement>(".safari-screen"));
    assert.deepEqual(screens().map(screen => [screen.dataset.screenWidth, screen.dataset.screenHeight]), [["390", "844"], ["844", "390"]]);
    for (const screen of screens()) {
      assert.ok(screen.querySelector(".safari-address-bar"));
      assert.equal(screen.querySelector<HTMLElement>(".audience-entry-text")!.style.fontSize, "96px");
    }
    const mobileEntries = () => Array.from(dom.window.document.querySelectorAll<HTMLButtonElement>(".safari-screen .audience-entry-text"));
    await act(async () => mobileEntries()[0].click());
    assert.equal(mobileEntries().length, 1, "Portrait and landscape entries can be inspected independently");
    await act(async () => mobileEntries()[0].click());
    const mobileVideos = () => screens().map(screen => screen.querySelector("video")!);
    if (soundButton().getAttribute("aria-pressed") === "false") await act(async () => soundButton().click());
    assert.equal(mobileVideos()[0].muted, false);
    assert.equal(mobileVideos()[1].muted, true, "Landscape stays muted to avoid duplicate audio");
    await act(async () => dom.window.document.querySelector<HTMLButtonElement>('button[aria-label="Refresh preview"]')!.click());
    assert.equal(mobileEntries().length, 2, "Refresh resets both mobile entry screens");
    await act(async () => pcButton().click());
    assert.equal(screens().length, 0);
    assert.ok(dom.window.document.querySelector(".browser-preview-frame"));
    assert.equal(dom.window.document.querySelectorAll("video").length, 1, "Switching back removes both mobile media elements");
  } finally {
    await act(async () => root.unmount());
    dom.window.close(); await rm(directory, { recursive: true, force: true });
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});
