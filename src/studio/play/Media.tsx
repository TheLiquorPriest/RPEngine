// UX §5.1, §5.4 and API ch. 10. Check media visibility under the same seat as the page.
// Object URLs never outlive their authorized image. Opening a plate fetches the full image on demand.
import { useEffect, useRef, useState } from "preact/hooks";
import { Dialog } from "../components";
import type { Picture, PlayClient } from "./client";
import { words } from "../workshop/http";

export function Illustration({ client, hash, alt, thumb = true, portrait }: {
  client: PlayClient; hash: string; alt: string; thumb?: boolean; portrait?: boolean;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  const [src, set] = useState<string>();
  const [failed, fail] = useState(false);
  const [attempt, retry] = useState(0);
  useEffect(() => {
    const ctrl = new AbortController();
    let url: string | undefined;
    set(undefined);
    fail(false);
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting || ctrl.signal.aborted) return;
      observer.disconnect();
      void client.media(hash, thumb, ctrl.signal).then(blob => {
        if (!ctrl.signal.aborted) set(url = URL.createObjectURL(blob));
      }, () => { if (!ctrl.signal.aborted) fail(true); });
    });
    observer.observe(ref.current!);
    return () => {
      ctrl.abort();
      observer.disconnect();
      if (url) URL.revokeObjectURL(url);
    };
  }, [client, hash, thumb, attempt]);
  return <span ref={ref} class={portrait ? "play-portrait" : "play-image"}>
    {src && <img alt={alt} src={src} />}
    {failed && !portrait && <button onClick={() => retry(attempt + 1)}>Retry image</button>}
  </span>;
}

export function Plate({ client, picture }: { client: PlayClient; picture: Picture }) {
  const [open, show] = useState(false);
  const caption = words(picture.caption ?? "", "Scene illustration");
  const hash = picture.mediaSha256;
  return <figure class="play-plate">
    <Illustration client={client} hash={hash} alt={caption} />
    <figcaption class="row"><span>{caption}</span><button onClick={() => show(true)}>Enlarge</button></figcaption>
    {open && <Dialog title={caption} close={() => show(false)}>
      <div class="play-zoom"><Illustration client={client} hash={hash} alt={caption} thumb={false} /></div>
    </Dialog>}
  </figure>;
}
