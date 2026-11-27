"use client";

import { useEffect } from "react";

export function useAdminScrollbar(backgroundColor: string) {
  useEffect(() => {
    const style = document.documentElement.style;
    const previous = style.getPropertyValue("--admin-page-background");
    style.setProperty("--admin-page-background", backgroundColor);
    return () => {
      if (previous) style.setProperty("--admin-page-background", previous);
      else style.removeProperty("--admin-page-background");
    };
  }, [backgroundColor]);
}
