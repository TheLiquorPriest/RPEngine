// Authenticated picture loader (`4.107`): fetches kept turn picture bytes over `RpeClient.rawBytes`
// (direct or extension relay), builds a safe blob or data URL, and revokes blob URLs on cleanup.

import { useEffect, useState } from "preact/hooks";
import type { RpeClient } from "./client";
import { safePictureMime } from "../shared/picture-failures";
import { errorWords } from "./words";

/** Encodes raw bytes as a base64 `data:` URL fallback when `URL.createObjectURL` is unavailable. */
function dataUrlOf(bytes: Uint8Array, mimeType: string): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return `data:${mimeType};base64,${btoa(binary)}`;
}

export interface PictureImageProps {
  client: Pick<RpeClient, "rawBytes">;
  route: string;
  mimeType: string;
  width?: number;
  height?: number;
  alt: string;
  class?: string;
}

/** Displays one kept picture fetched via RPE's authenticated route, showing a compact error if missing/failed. */
export function PictureImage(props: PictureImageProps) {
  const [src, setSrc] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    let revokedUrl: string | null = null;
    setSrc(null);
    setProblem(null);

    props.client
      .rawBytes(props.route)
      .then(({ bytes, contentType }) => {
        if (!alive) return;
        const mime = safePictureMime(bytes, contentType ?? props.mimeType);
        if (mime === null) {
          setProblem("The picture file is not a supported image type.");
          return;
        }
        if (typeof URL.createObjectURL === "function") {
          const blobUrl = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: mime }));
          revokedUrl = blobUrl;
          setSrc(blobUrl);
        } else {
          setSrc(dataUrlOf(bytes, mime));
        }
      })
      .catch((error: unknown) => {
        if (alive) setProblem(errorWords(error));
      });

    return () => {
      alive = false;
      if (revokedUrl !== null && typeof URL.revokeObjectURL === "function") {
        URL.revokeObjectURL(revokedUrl);
      }
    };
  }, [props.client, props.route, props.mimeType]);

  if (problem !== null) {
    return (
      <span class="rpe-meta rpe-picture-error" role="status" data-picture-error>
        Could not load picture: {problem}
      </span>
    );
  }
  if (src === null) {
    return (
      <span class="lre-muted rpe-meta" data-picture-loading>
        Loading picture…
      </span>
    );
  }
  return (
    <img
      src={src}
      alt={props.alt}
      class={props.class}
      width={props.width}
      height={props.height}
      loading="lazy"
      data-picture-route={props.route}
    />
  );
}
