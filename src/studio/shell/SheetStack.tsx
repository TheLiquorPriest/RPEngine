// UX 3.4–3.5. The shell coordinates native sheets opened by every posture.
import { createContext } from "preact";
import { Dialog } from "../components/interactive-primitives";
import { useContext, useLayoutEffect, useMemo, useState } from "preact/hooks";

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

// Editors own their saved baseline. An in-flight save must finish before its
// editor can be discarded, including on hardware Back and hash navigation.
// Use the original submitter so validation, revision checks, errors and
// the editor's success/close behavior stay with the owning form.
function saveForm(form:HTMLFormElement|null) {
  if (!form) return;
  const buttons=Array.from(form.querySelectorAll<HTMLButtonElement>('button[type="submit"],button:not([type])'))
    .filter(button=>button.form===form && /^save\b/i.test(button.textContent?.trim() ?? ""));
  if (buttons.length!==1 || buttons[0].matches(":disabled")) return;
  return ()=>{if (form.isConnected && !buttons[0].matches(":disabled")) form.requestSubmit(buttons[0]);};
}

type Switch = (next:()=>void)=>void;
export function useTransitionGuard() {
  const [pending,ask]=useState<{next:()=>void;busy:boolean;save?:()=>void}>();
  const registry=useMemo(()=>{
    const editors=new Map<symbol,{busy:boolean;save?:()=>void}>();
    const inputs=new Set<HTMLElement>();
    const guard:Switch=next=>{
      for (const field of inputs) if (!field.isConnected) inputs.delete(field);
      if (!editors.size && !inputs.size) return next();
      const forms=new Set([...inputs].map(input=>input.closest("form")));
      const owners=[...editors.values()];
      const save=owners.length===1 ? owners[0].save : owners.length===0 && forms.size===1 ? saveForm([...forms][0]) : undefined;
      ask({next,busy:owners.some(editor=>editor.busy),save});
    };
    return {editors,inputs,guard};
  },[]);
  useLayoutEffect(()=>{
    // Also cover native authoring forms outside the revision-aware editors.
    function changed(e:Event) {
      const field=e.target;
      if (!(field instanceof HTMLElement) || !field.closest(".workshop-posture,.sys-main form") ||
        field.closest("[data-draft-owner],dialog,.compose-wrap,[role=combobox]") ||
        !field.matches("textarea,input:not([type=search]):not([type=file]),form select,[contenteditable=true]")) return;
      registry.inputs.add(field);
    }
    function submitted(e:Event) {
      const form=e.target;
      if (!(form instanceof HTMLFormElement)) return;
      for (const field of registry.inputs) {
        if (form.contains(field) || "form" in field && field.form===form) registry.inputs.delete(field);
      }
    }
    document.addEventListener("input",changed,true);
    document.addEventListener("submit",submitted,true);
    document.addEventListener("reset",submitted,true);
    return ()=>{
      document.removeEventListener("input",changed,true);
      document.removeEventListener("submit",submitted,true);
      document.removeEventListener("reset",submitted,true);
    };
  },[registry]);
  const stay=()=>ask(undefined);
  return {registry,dialog:pending && <Dialog title={pending.busy?"Saving edits":"Unsaved edits"} close={stay}>
    <p>{pending.busy?"Wait for the save to finish before switching.":"Switching will discard your unsaved changes."}</p>
    <div class="row">
      {!pending.busy && pending.save && <button class="primary" onClick={()=>{stay();pending.save?.();}}>Save</button>}
      <button onClick={stay}>Keep Draft</button>
      {!pending.busy && <button class="danger" onClick={()=>{
        if ([...registry.editors.values()].some(editor=>editor.busy)) return ask({...pending,busy:true});
        registry.inputs.clear();
        stay();
        pending.next();
      }}>Discard</button>}</div>
  </Dialog>};
}
export const TransitionContext=createContext<ReturnType<typeof useTransitionGuard>["registry"]|undefined>(undefined);
export function useUnsavedChanges(changed:boolean,busy=false,save?:()=>void) {
  const registry=useContext(TransitionContext);
  useLayoutEffect(()=>{
    if (!registry || !changed && !busy) return;
    const id=Symbol();
    registry.editors.set(id,{busy,save});
    return ()=>registry.editors.delete(id);
  },[registry,changed,busy,save]);
  return registry?.guard ?? ((next:()=>void)=>next());
}

// Keep the page's vertical anchor intact, even on route changes or resize.
export function useTabCentering() {
  useLayoutEffect(()=>{
    const selected='[aria-current=page],[aria-pressed=true],[role=tab][aria-selected=true]';
    function center(tab:Element) {
      const strip=tab.parentElement;
      if (!strip?.matches("nav,.segments,[role=tablist],.sys-links") || strip.scrollWidth<=strip.clientWidth) return;
      const item=tab.getBoundingClientRect(),box=strip.getBoundingClientRect();
      strip.scrollLeft+=item.left-box.left+(item.width-box.width)/2;
    }
    const all=()=>document.querySelectorAll(selected).forEach(center);
    const observer=new MutationObserver(records=>{
      for (const r of records) {
        if (r.type==="attributes" && r.target instanceof Element && r.target.matches(selected)) center(r.target);
        for (const node of r.addedNodes) if (node instanceof Element) {
          if (node.matches(selected)) center(node);
          node.querySelectorAll(selected).forEach(center);
        }
      }
    });
    observer.observe(document.body,{subtree:true,childList:true,attributeFilter:["aria-current","aria-pressed","aria-selected"]});
    all();
    addEventListener("resize",all);
    return ()=>{observer.disconnect();removeEventListener("resize",all);};
  },[]);
}

const dirty=new WeakMap<HTMLDialogElement,HTMLFormElement|null>();
export function SheetStack({onTop}:{onTop(sheet?:HTMLDialogElement):void}) {
  const [discard,ask]=useState<{close():void;save?:()=>void}>();
  const closer=':scope > .dialog-head :is([aria-label="Close"],[aria-label="Done"])';
  useLayoutEffect(()=>{
    const controller=new AbortController(),options={capture:true,signal:controller.signal};
    const stack:HTMLDialogElement[]=[];
    let popping=false,dismissing=false;
    function dismiss(sheets:HTMLDialogElement[],hardware=false) {
      if (dismissing) return;
      if (sheets.some(sheet=>sheet.querySelector<HTMLButtonElement>(closer)?.disabled)) {
        if (hardware) push();
        return;
      }
      const close=()=>{
        if (dismissing) return;
        dismissing=true;
        try {
          for (const sheet of sheets) {
            dirty.delete(sheet);
            const idx=stack.indexOf(sheet);
            if (idx>=0) stack.splice(idx,1);
            if (sheet.isConnected && sheet.open) sheet.dispatchEvent(new Event("cancel",{cancelable:true}));
          }
        } finally {
          dismissing=false;
        }
      };
      if (!sheets.some(sheet=>dirty.has(sheet))) close();
      else {
        if (hardware) push();
        const changed=sheets.filter(sheet=>dirty.has(sheet));
        ask({close,save:changed.length===1 ? saveForm(dirty.get(changed[0]) ?? null) : undefined});
      }
    }
    function discardSheet(sheet:HTMLDialogElement) {
      return !!sheet.querySelector(":scope > .sheet-discard");
    }
    function push() {
      history.pushState({...history.state,studioSheets:stack.length,studioRoute:location.hash},"",location.href);
    }
    function reconcile() {
      const route=history.state?.studioRoute===location.hash;
      const depth=route ? Number(history.state.studioSheets) : 0;
      for (let i=stack.length-1;i>=0;i--) if (!stack[i].isConnected || !stack[i].open) stack.splice(i,1);
      for (const sheet of document.querySelectorAll<HTMLDialogElement>("dialog[open]")) {
        if (dirty.get(sheet)?.isConnected===false) dirty.delete(sheet);
        if (stack.includes(sheet)) continue;
        stack.push(sheet);
        if (stack.length>depth) push();
      }
      // Only confirmation modals overlay another page. Keep the underlying
      // native dialogs mounted and retain their scroll, fields and focus return.
      const top=stack.at(-1);
      const overlay=top?.matches(".modal") && !top.querySelector("textarea,input,select,[contenteditable]");
      stack.forEach((sheet,i)=>{
        sheet.toggleAttribute("data-sheet-under",sheet!==top);
        sheet.toggleAttribute("data-sheet-covered",sheet!==top && !(overlay && i===stack.length-2));
        sheet.toggleAttribute("data-sheet-page",i>0 && (sheet!==top || !overlay));
        const head=sheet.querySelector(":scope > .dialog-head");
        const existing=head?.querySelector(".sheet-pager");
        if (!i || discardSheet(sheet)) {existing?.remove();return;}
        if (!head) return;
        const nav=existing ?? document.createElement("div");
        if (!existing) {
          nav.className="sheet-pager";
          for (const label of ["← Back","Close All"]) {
            const button=document.createElement("button");
            button.type="button";
            button.textContent=label;
            nav.append(button);
          }
          head.append(nav);
        }
        const [back,all]=nav.querySelectorAll("button");
        const parent=stack[i-1].querySelector(":scope > .dialog-head h3")?.textContent;
        back.title=parent ? "Back to "+parent : "Back";
        back.onclick=()=>dismiss([sheet]);
        all.onclick=()=>dismiss([...stack].reverse());
      });
      onTop(stack.at(-1));
      if (!popping && depth>stack.length) {
        popping=true;
        history.go(stack.length-depth);
      }
    }
    function back() {
      if (popping) {popping=false;return;}
      if (dismissing) return;
      const top=stack.at(-1);
      if (!top) return;
      dismiss([top],true);
    }
    document.addEventListener("input",e=>{
      const input=e.target;
      if (!(input instanceof HTMLElement) || !input.matches("textarea,input:not([type=search]),select,[contenteditable]")) return;
      const sheet=input.closest("dialog");
      if (!sheet || input.closest('[role="combobox"],.compose-wrap,[data-draft-owner]')) return;
      const form=input.closest("form");
      dirty.set(sheet,dirty.has(sheet) && dirty.get(sheet)!==form ? null : form);
    },options);
    function guard(e:Event) {
      const target=e.target;
      if (!(target instanceof Element)) return;
      const sheet=target.closest("dialog");
      if (!sheet || e.type==="click" && !target.closest('[aria-label="Close"],[aria-label="Done"],a[href],.sheet-cancel')) return;
      if (e.type==="lostpointercapture" && (!target.matches(".grab") || parseFloat(sheet.style.translate.split(" ")[1] || "0")<=80)) return;
      if (dirty.has(sheet)) {
        e.preventDefault();
        e.stopImmediatePropagation();
        sheet.style.translate="";
        dismiss([sheet]);
      }
    }
    for (const event of ["cancel","click","lostpointercapture"]) document.addEventListener(event,guard,options);
    window.addEventListener("popstate",back,options);
    const observer=new MutationObserver(records=>{
      if (records.some(r=>r.target instanceof HTMLDialogElement ||
        [...r.addedNodes,...r.removedNodes].some(n=>n instanceof Element && (n.matches("dialog,form") || n.querySelector("dialog,form"))))) reconcile();
    });
    observer.observe(document.body,{childList:true,subtree:true,attributeFilter:["open"]});
    reconcile();
    return ()=>{
      controller.abort();
      observer.disconnect();
    };
  },[onTop]);
  return discard ? <Dialog title="Unsaved changes" close={()=>ask(undefined)}>
    <p class="sheet-discard">Keep the draft open to finish editing or save your work.</p>
    <div class="row">
      {discard.save && <button class="primary" onClick={()=>{ask(undefined);discard.save?.();}}>Save</button>}
      <button onClick={()=>ask(undefined)}>Keep Draft</button>
      <button class="danger" onClick={()=>{ask(undefined);discard.close();}}>Discard</button></div>
  </Dialog> : null;
}
