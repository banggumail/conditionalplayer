import { AdminError, adminErrorResponse } from "./admin-access";
import { UploadError } from "./resumable-upload.ts";
import { UploadSpaceError } from "./upload-space.ts";

export function uploadErrorResponse(error: unknown) {
  if (error instanceof UploadError || error instanceof UploadSpaceError) return adminErrorResponse(new AdminError(error.status, error.message));
  if (error instanceof SyntaxError || (error instanceof Error && error.message === "EMPTY_UPLOAD")) return adminErrorResponse(new AdminError(400, "업로드 요청을 확인해주세요."));
  if (error instanceof Error && error.message === "UPLOAD_TOO_LARGE") return adminErrorResponse(new AdminError(413, "전송 단위가 너무 큽니다. Retry를 눌러 다시 시도해주세요."));
  const code = (error as NodeJS.ErrnoException)?.code;
  if (code === "ENOSPC" || code === "EDQUOT") return adminErrorResponse(new AdminError(507, "서버 저장 공간이 부족합니다. 공간을 확보한 뒤 Retry를 눌러주세요."));
  if (code === "EACCES" || code === "EPERM") return adminErrorResponse(new AdminError(503, "서버의 업로드 폴더에 쓰기 권한이 없습니다."));
  return adminErrorResponse(error);
}
