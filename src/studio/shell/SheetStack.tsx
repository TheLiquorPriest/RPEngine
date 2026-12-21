// UX 3.4–3.5. The shell coordinates native sheets opened by every posture.
import { useLayoutEffect, useState } from "preact/hooks";

export function useMedia(query:string) {
  const [matches,set]=useState(()=>matchMedia(query).matches);
  useLayoutEffect(()=>{
    const media=matchMedia(query);
    const sync=()=>set(media.matches);
    sync();
    media.addEventListener("change",sync);
    return ()=>media.removeEventListener("change",sync);
  },[query]);
  return matches;
}

export function useViewport() {
  useLayoutEffect(()=>{
    const root=document.documentElement,viewport=window.visualViewport;
    const resize=()=>{
      const height=viewport?.height ?? innerHeight;
      root.style.setProperty("--vvh",height+"px");
      root.style.setProperty("--kb-inset",Math.max(0,innerHeight-height-(viewport?.offsetTop ?? 0))+"px");
    };
    resize();
    window.addEventListener("resize",resize);
    viewport?.addEventListener("resize",resize);
    viewport?.addEventListener("scroll",resize);
    return ()=>{
      window.removeEventListener("resize",resize);
      viewport?.removeEventListener("resize",resize);
      viewport?.removeEventListener("scroll",resize);
    };
  },[]);
}

const dirty=new WeakSet<HTMLDialogElement>();
function mayClose(sheet:HTMLDialogElement) {
  if (!dirty.has(sheet)) return true;
  if (!window.confirm("Discard unsaved changes?")) return false;
  dirty.delete(sheet);
  return true;
}

export function SheetStack({onTop}:{onTop(sheet?:HTMLDialogElement):void}) {
  const closer=':scope > .dialog-head :is([aria-label="Close"],[aria-label="Done"])';
  useLayoutEffect(()=>{
    const controller=new AbortController(),options={capture:true,signal:controller.signal};
    const stack:HTMLDialogElement[]=[];
    let popping=false;
    const suspended=new WeakSet<HTMLDialogElement>();
    function push() {
      history.pushState({...history.state,studioSheets:stack.length,studioRoute:location.hash},"",location.href);
    }
    function reconcile() {
      const route=history.state?.studioRoute===location.hash;
      const depth=route ? Number(history.state.studioSheets) : 0;
      for (let i=stack.length-1;i>=0;i--) if (!stack[i].isConnected || !stack[i].open && !suspended.has(stack[i])) stack.splice(i,1);
      for (const sheet of document.querySelectorAll<HTMLDialogElement>("dialog[open]")) {
        if (stack.includes(sheet)) continue;
        stack.push(sheet);
        if (stack.length>depth) push();
      }
      // Temporarily take replaced sheets out of the top layer. The original
      // component stays mounted, preserving form state and its native close path.
      const visible=stack.length>2 ? [stack[0],stack.at(-1)!] : stack;
      for (const sheet of stack) if (!visible.includes(sheet) && sheet.open) {
        suspended.add(sheet);
        sheet.dataset.sheetCovered="";
        sheet.close();
      }
      for (const sheet of visible) if (suspended.has(sheet)) {
        suspended.delete(sheet);
        delete sheet.dataset.sheetCovered;
        sheet.showModal();
      }
      stack.forEach((sheet,i)=>{
        sheet.toggleAttribute("data-sheet-under",sheet!==stack.at(-1));
        const head=sheet.querySelector(":scope > .dialog-head");
        const back=head?.querySelector(".sheet-back");
        if (i<2) back?.remove();
        else if (head && !back) {
          const button=document.createElement("button");
          button.type="button";
          button.className="sheet-back";
          button.textContent="← Back to "+(stack[i-1].querySelector(":scope > .dialog-head h3")?.textContent ?? "previous");
          button.onclick=()=>sheet.querySelector<HTMLButtonElement>(closer)?.click();
          head.prepend(button);
        }
      });
      onTop(stack.at(-1));
      if (!popping && depth>stack.length) {
        popping=true;
        history.go(stack.length-depth);
      }
    }
    function back() {
      if (popping) {popping=false;return;}
      const top=stack.at(-1);
      if (!top) return;
      const close=top.querySelector<HTMLButtonElement>(closer);
      if (close?.disabled || !mayClose(top)) {push();return;}
      top.dispatchEvent(new Event("cancel",{cancelable:true}));
      requestAnimationFrame(()=>{if (top.isConnected && top.open && stack.at(-1)===top) push();});
    }
    document.addEventListener("input",e=>{
      const input=e.target;
      if (!(input instanceof HTMLElement) || !input.matches("textarea,input:not([type=search]),select,[contenteditable]")) return;
      const sheet=input.closest("dialog");
      if (sheet && !input.closest('[role="combobox"],.compose-wrap')) dirty.add(sheet);
    },options);
    function guard(e:Event) {
      const target=e.target;
      if (!(target instanceof Element)) return;
      const sheet=target.closest("dialog");
      if (!sheet || e.type==="click" && !target.closest('[aria-label="Close"],[aria-label="Done"],a[href],.sheet-cancel')) return;
      if (e.type==="lostpointercapture" && (!target.matches(".grab") || parseFloat(sheet.style.translate.split(" ")[1] || "0")<=80)) return;
      if (!mayClose(sheet)) {
        e.preventDefault();
        e.stopImmediatePropagation();
        sheet.style.translate="";
      }
    }
    for (const event of ["cancel","click","lostpointercapture"]) document.addEventListener(event,guard,options);
    window.addEventListener("popstate",back,options);
    const observer=new MutationObserver(records=>{
      if (records.some(r=>r.target instanceof HTMLDialogElement ||
        [...r.addedNodes,...r.removedNodes].some(n=>n instanceof Element && (n.matches("dialog") || n.querySelector("dialog"))))) reconcile();
    });
    observer.observe(document.body,{childList:true,subtree:true,attributeFilter:["open"]});
    reconcile();
    return ()=>{
      controller.abort();
      observer.disconnect();
      for (const sheet of stack) if (suspended.has(sheet) && sheet.isConnected) {
        delete sheet.dataset.sheetCovered;
        sheet.showModal();
      }
    };
  },[onTop]);
  return null;
}
