import { z } from "zod";

const areaSchema = z.object({ code: z.string().regex(/^\d{10}$/), name: z.string().trim().min(1).max(80) }).strict();
export const weatherLocationSchema = z.object({
  code: z.string().regex(/^\d{10}$/), name: z.string().trim().min(1).max(160),
  nx: z.number().int().min(1).max(149), ny: z.number().int().min(1).max(253),
  province: areaSchema, city: areaSchema.nullable(), district: areaSchema.nullable(),
}).strict().superRefine((location, ctx) => {
  if ((location.district && !location.city) || location.code !== (location.district ?? location.city ?? location.province).code) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: "올바른 위치를 선택해주세요." });
  }
});
export type WeatherLocation = z.infer<typeof weatherLocationSchema>;
export type RegionOption = { code: string; name: string; nx: number; ny: number };
export type RegionLevel = "province" | "city" | "district";

export const DEFAULT_WEATHER_LOCATION: WeatherLocation = {
  code: "1144066000", name: "서울시 마포구 서교동 396-48", nx: 59, ny: 126,
  province: { code: "1100000000", name: "서울특별시" },
  city: { code: "1144000000", name: "마포구" }, district: { code: "1144066000", name: "서교동" },
};

export function createWeatherLocation(province: RegionOption, city: RegionOption | null = null, district: RegionOption | null = null): WeatherLocation {
  const selected = district ?? city ?? province;
  const area = (value: RegionOption) => ({ code: value.code, name: value.name });
  return { code: selected.code, name: [province, city, district].filter(value => value !== null).map(value => value.name).join(" "),
    nx: selected.nx, ny: selected.ny, province: area(province), city: city && area(city), district: district && area(district) };
}
