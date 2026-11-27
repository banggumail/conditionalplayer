import { z } from "zod";

export const weatherApiSchema = z.object({
  serviceKey: z.string().trim().min(1, "API Key를 입력해주세요.").max(2048, "API Key가 너무 깁니다.")
    .regex(/^\S+$/, "공백 없이 Decoding 인증키를 입력해주세요."),
}).strict();

export type WeatherApiStatus = { configured: boolean; source: "admin" | "environment" | null; updatedAt: string | null };
