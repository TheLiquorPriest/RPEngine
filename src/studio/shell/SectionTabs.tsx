// UX §§13.7–13.8. A single tab stop with keyboard selection for linked panels.
export function SectionTabs({id,label,titles,active,select}:{
  id:string;label:string;titles:readonly string[];active:number;select(index:number):void;
}) {
  return <div role="tablist" aria-label={label} class="section-tabs">
    {titles.map((title,i)=><button type="button" key={title} id={id+"-"+i} role="tab"
      aria-selected={active===i} aria-controls={id} tabIndex={active===i ? 0 : -1} onClick={()=>select(i)}
      onKeyDown={event=>{
        const n=titles.length;
        const next=event.key==="Home" ? 0 : event.key==="End" ? n-1 :
          event.key==="ArrowLeft" ? (i+n-1)%n : event.key==="ArrowRight" ? (i+1)%n : undefined;
        if (next===undefined) return;
        event.preventDefault();
        select(next);
        document.getElementById(id+"-"+next)?.focus();
      }}>{title}</button>)}
  </div>;
}
