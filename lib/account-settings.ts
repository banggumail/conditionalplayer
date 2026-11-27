import { z } from "zod";

export const accountSettingsSchema = z.object({
  username: z.string().trim().min(1, "아이디를 입력해주세요.").max(64, "아이디는 64자 이하로 입력해주세요.")
    .regex(/^\S+$/, "아이디에는 공백을 사용할 수 없습니다."),
  currentPassword: z.string().min(1, "현재 비밀번호를 입력해주세요.").max(128),
  newPassword: z.union([z.literal(""), z.string().min(4, "새 비밀번호는 4자 이상으로 입력해주세요.").max(128, "비밀번호는 128자 이하로 입력해주세요.")]),
  confirmPassword: z.string().max(128),
}).strict().refine(value => value.newPassword === value.confirmPassword, {
  message: "새 비밀번호와 확인 입력이 일치하지 않습니다.", path: ["confirmPassword"],
});
