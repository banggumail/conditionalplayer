"use client";
import { useEffect } from "react";
import { faviconLinks, type FaviconAsset } from "@/lib/favicon-protocol";

export function useFavicon(icon: FaviconAsset | null) {
  useEffect(() => {
    for (const link of document.head.querySelectorAll('link[rel="icon"], link[rel="shortcut icon"], link[rel="apple-touch-icon"]')) link.remove();
    for (const attributes of faviconLinks(icon)) {
      const link = document.createElement("link");
      Object.assign(link, attributes); document.head.appendChild(link);
    }
  }, [icon]);
}
