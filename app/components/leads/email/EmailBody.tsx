"use client";
import { useEffect, useRef, useState } from "react";

/**
 * Viser HTML fra e-poster i en sandkasse-iframe. E-post fra kunder kan
 * inneholde skript og stiler; i iframe kan de verken kjøre eller ødelegge
 * resten av dashboardet. Høyden følger innholdet.
 */
export default function EmailBody({ html }: { html: string }) {
  const ref = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(60);

  const doc = `<!doctype html><html><head><meta charset="utf-8"><base target="_blank">
<style>
  html,body{margin:0;padding:0;}
  body{font-family:ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif;font-size:14px;line-height:1.55;color:#1f2937;overflow-wrap:anywhere;}
  a{color:#1869ff;}
  img{max-width:100%;height:auto;}
  p{margin:0 0 10px;}
  table{max-width:100%;}
  blockquote{margin:0 0 0 8px;padding-left:10px;border-left:3px solid #e5e7eb;color:#6b7280;}
</style></head><body>${html}</body></html>`;

  useEffect(() => {
    const iframe = ref.current;
    if (!iframe) return;
    let observer: ResizeObserver | null = null;
    const measure = () => {
      const body = iframe.contentDocument?.body;
      if (body) setHeight(Math.max(40, body.scrollHeight + 4));
    };
    const onLoad = () => {
      measure();
      const body = iframe.contentDocument?.body;
      if (body && typeof ResizeObserver !== "undefined") {
        observer = new ResizeObserver(measure);
        observer.observe(body);
      }
      // Bilder kan laste etter onload.
      iframe.contentDocument?.querySelectorAll("img").forEach((img) =>
        img.addEventListener("load", measure),
      );
    };
    iframe.addEventListener("load", onLoad);
    return () => {
      iframe.removeEventListener("load", onLoad);
      observer?.disconnect();
    };
  }, [html]);

  return (
    <iframe
      ref={ref}
      title="E-post"
      srcDoc={doc}
      // Ingen allow-scripts: skript i e-posten kjører aldri.
      sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"
      className="block w-full border-0"
      style={{ height }}
    />
  );
}
