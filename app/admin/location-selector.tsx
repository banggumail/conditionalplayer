"use client";

import { useEffect, useState } from "react";
import { createWeatherLocation, type RegionLevel, type RegionOption, type WeatherLocation } from "@/lib/weather-location.ts";

function useRegions(level: RegionLevel, province: string, city: string, retry: number) {
  const key = `${level}:${province}:${city}:${retry}`;
  const enabled = level !== "district" || !!city;
  const [state, setState] = useState<{ key: string; regions: RegionOption[]; loading: boolean; error: string }>({ key: "", regions: [], loading: true, error: "" });
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    const query = new URLSearchParams({ level });
    if (level !== "province") query.set("province", province);
    if (level === "district") query.set("city", city);
    void (async () => {
      try {
        const response = await fetch(`/api/admin/locations?${query}`, { signal: controller.signal });
        const data = await response.json();
        if (!response.ok || !Array.isArray(data.regions)) throw new Error(data.error || "지역 목록을 불러오지 못했습니다.");
        if (!controller.signal.aborted) setState({ key, regions: data.regions, loading: false, error: "" });
      } catch (error) {
        if (!controller.signal.aborted) setState({ key, regions: [], loading: false, error: error instanceof Error ? error.message : "지역 목록을 불러오지 못했습니다." });
      }
    })();
    return () => controller.abort();
  }, [level, province, city, retry, key, enabled]);
  return !enabled ? { regions: [], loading: false, error: "" } : state.key === key ? state : { regions: [], loading: true, error: "" };
}

export default function LocationSelector({ location, onChange, disabled }: {
  location: WeatherLocation; onChange: (location: WeatherLocation) => void; disabled: boolean;
}) {
  const [retry, setRetry] = useState(0);
  const provinces = useRegions("province", "", "", retry);
  const cities = useRegions("city", location.province.code, "", retry);
  const districts = useRegions("district", location.province.code, location.city?.code ?? "", retry);
  const province = provinces.regions.find(region => region.code === location.province.code);
  const city = cities.regions.find(region => region.code === location.city?.code);
  const error = provinces.error || cities.error || districts.error;
  const options = (regions: RegionOption[], selected: { code: string; name: string } | null) => {
    const rows = selected && !regions.some(region => region.code === selected.code) ? [selected, ...regions] : regions;
    return rows.map(region => <option key={region.code} value={region.code}>{region.name}</option>);
  };
  return <fieldset className="location-fieldset">
    <legend>Location</legend>
    <div className="location-selectors">
      <select aria-label="시·도" value={location.province.code} disabled={disabled || provinces.loading || !provinces.regions.length} onChange={event => {
        const next = provinces.regions.find(region => region.code === event.target.value);
        if (next) onChange(createWeatherLocation(next));
      }}>{options(provinces.regions, location.province)}</select>
      <select aria-label="시·군·구" value={location.city?.code ?? ""} disabled={disabled || cities.loading || !province} onChange={event => {
        const next = cities.regions.find(region => region.code === event.target.value) ?? null;
        if (province) onChange(createWeatherLocation(province, next));
      }}><option value="">전체</option>{options(cities.regions, location.city)}</select>
      <select aria-label="읍·면·동" value={location.district?.code ?? ""} disabled={disabled || districts.loading || !province || !city} onChange={event => {
        const next = districts.regions.find(region => region.code === event.target.value) ?? null;
        if (province && city) onChange(createWeatherLocation(province, city, next));
      }}><option value="">전체</option>{options(districts.regions, location.district)}</select>
    </div>
    {error && <div className="location-error"><p className="admin-error" role="alert">{error}</p><button type="button" disabled={disabled} onClick={() => setRetry(value => value + 1)}>Retry</button></div>}
  </fieldset>;
}
