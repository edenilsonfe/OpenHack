import { z } from "zod";

const point=z.number().finite().min(0).max(32768);
const label=z.string().max(240).regex(/^[^\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]*$/);
const element=z.object({
  kind:label.min(1).max(100), text:label.optional(), key:label.min(1).max(120).optional(),
  bounds:z.tuple([point,point,point,point]), parent:z.number().int().min(0).max(511).optional(),
  enabled:z.boolean().optional(),selected:z.boolean().optional(),
  color:z.string().regex(/^#[a-fA-F0-9]{6}$/).optional(),fontSize:z.number().positive().max(512).optional(),
}).strict();
export const layoutSchema=z.object({
  version:z.literal(1), width:point.int().positive(),height:point.int().positive(),
  items:z.array(element).min(1).max(512),
}).strict().refine(frame=>{
  const keys=new Set<string>();
  for (const [i,row] of frame.items.entries()) {
    const [x,y,r,b]=row.bounds;
    if (r<=x || b<=y || r>frame.width || b>frame.height || (row.parent!==undefined && row.parent>=i)) return false;
    if (row.key && keys.has(row.key)) return false;
    if (row.key) keys.add(row.key);
  }
  return true;
});
export type Layout=z.infer<typeof layoutSchema>;
type Item=Layout["items"][number];
function normalized({bounds:[x,y,r,b]}:Item,frame:Layout) {
  return [x/frame.width,y/frame.height,(r-x)/frame.width,(b-y)/frame.height];
}
function parents(frame:Layout) {
  return frame.items.map(row=>row.parent===undefined?"":frame.items[row.parent]!.kind);
}
const kindName=(v:Item)=>v.key ?? v.text ?? v.kind;
export function compareLayouts(reference:Layout,actual:Layout) {
  const available=new Set(actual.items.map((_,i)=>i));
  const links=new Map<number,number>();
  const difference:{name:string;changes:string[]}[]=[];
  const from=parents(reference),to=parents(actual);
  const measured={color:0,fontSize:0,enabled:0,selected:0};
  // Give stable keys priority. Without a key, match same-kind, same-text
  // controls in document order. Ambiguous changes remain missing/added.
  for(const [i,row] of reference.items.entries()) {
    const j=actual.items.findIndex((v,j)=>available.has(j) && (row.key ?
      v.key===row.key : !v.key && v.kind===row.kind && v.text===row.text));
    if(j<0) { difference.push({name:kindName(row),changes:["missing"]});continue; }
    links.set(i,j);
    available.delete(j);
    const target=actual.items[j]!;
    const changes:string[]=[];
    const a=normalized(row,reference),b=normalized(target,actual);
    if(row.kind!==target.kind) changes.push("type");
    if(row.text!==target.text) changes.push("text");
    if (a.slice(0,2).some((n,k)=>Math.abs(n-b[k]!)>0.01)) changes.push("position");
    if (a.slice(2).some((n,k)=>Math.abs(n-b[k+2]!)>0.01)) changes.push("size");
    if (from[i]!==to[j] || (row.parent!==undefined && (!links.has(row.parent) || links.get(row.parent)!==target.parent)))
      changes.push("parent");
    for (const field of ["color","fontSize","enabled","selected"] as const) {
      if (row[field]===undefined || target[field]===undefined) continue;
      measured[field]++;
      if (String(row[field]).toLowerCase()!==String(target[field]).toLowerCase()) changes.push(field);
    }
    if (changes.length) difference.push({name:kindName(row),changes});
  }
  for(const j of available) difference.push({name:kindName(actual.items[j]!),changes:["added"]});
  return {matched:links.size,missing:reference.items.length-links.size,added:available.size,measured,difference};
}
