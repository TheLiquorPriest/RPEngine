// API §§1.3, 2, 6, 12. Seek by both parts of a non-unique sort key.
import { obj, opt, str } from "@earendil-works/pi-schema";
import { invalid, page, slice } from "../server/wire";

export const directory=obj({cursor:page.cursor,limit:page.limit,q:opt(str({maxLength:512}))});
export function position(cursor:string) {
  const match=/^(-?\d+):(.+)$/.exec(cursor);
  if (!match || !Number.isSafeInteger(Number(match[1]))) invalid();
  return {order:Number(match[1]),id:match[2]};
}
export function directoryPage<T>(rows:T[],limit:number,key:(row:T)=>string) {
  const {items,nextCursor}=slice(rows,limit,key,0,"");
  return {items,nextCursor};
}
