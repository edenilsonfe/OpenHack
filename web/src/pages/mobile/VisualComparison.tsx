import { useEffect, useRef, useState } from "react";
import { compareLayouts, layoutSchema, type Layout } from "../../../../src/shared/mobile/layout";
import { errorMessage } from "../../api";
import { Button } from "../../components/controls/Button";
import { ErrorBanner } from "../../components/ui";
import { ProjectPreview } from "./Reconstruction";
import { useStudio } from "./studio";

type LocalFile={kind:"image"|"video"|"notes";value:string}|{kind:"layout";value:Layout};
async function readFile(file:File):Promise<LocalFile> {
  if(file.name.endsWith(".json") && file.size<=512*1024) {
    try { return {kind:"layout",value:layoutSchema.parse(JSON.parse(await file.text()))}; }
    catch { throw new Error("Choose a valid layout.json with up to 512 visible controls."); }
  }
  if (["video/mp4","video/webm"].includes(file.type)&&file.size<=100*1024*1024) return {kind:"video",value:URL.createObjectURL(file)};
  if (["text/plain","text/markdown"].includes(file.type) && file.size<=65536) return {kind:"notes",value:await file.text()};
  if (!["image/png","image/jpeg","image/webp"].includes(file.type) || file.size>8*1024*1024) throw new Error("Choose a PNG, JPEG or WebP up to 8 MiB, a video up to 100 MiB or text up to 64 KiB.");
  const src=await new Promise<string>((resolve,reject)=>{
    const reader=new FileReader();
    reader.onload=()=>resolve(String(reader.result));
    reader.onerror=()=>reject(new Error("Cannot read this reference."));
    reader.readAsDataURL(file);
  });
  return {kind:"image",value:src};
}
type Pixels={width:number;height:number;data:Uint8ClampedArray};
function sample(image:HTMLImageElement):Pixels {
  const canvas=document.createElement("canvas");
  canvas.width=96;canvas.height=192;
  const ctx=canvas.getContext("2d")!;
  ctx.drawImage(image,0,0,96,192);
  return {width:image.naturalWidth,height:image.naturalHeight,data:ctx.getImageData(0,0,96,192).data};
}
export function difference(left:Uint8ClampedArray,right:Uint8ClampedArray) {
  if (left.length!==96*192*4 || right.length!==left.length) throw new Error("Invalid sample.");
  const grid=Array<number>(8*16).fill(0);
  let count=0;
  for(let i=0;i<left.length;i+=4) {
    if ([0,1,2,3].some(j=>Math.abs(left[i+j]!-right[i+j]!)>24)) {
      count++;
      const cell=Math.floor(i/(96*4*12))*8+Math.floor((i/4%96)/12);
      grid[cell]=grid[cell]!+1;
    }
  }
  return {count,grid};
}

function Reference({name,onPixels,onLayout}:{name:string;onPixels:(pixels?:Pixels)=>void;onLayout:(value?:Layout)=>void}) {
  const [file,set]=useState<LocalFile>();
  const [error,warn]=useState<string|null>(null);
  const nonce=useRef(0);
  useEffect(()=>()=>{if(file?.kind==="video")URL.revokeObjectURL(file.value);},[file]);
  useEffect(()=>()=>{nonce.current++;},[]);
  const read=async(input?:File)=>{
    const n=++nonce.current;
    onPixels();onLayout();set(undefined);warn(null);
    if(!input)return;
    try {
      const result=await readFile(input);
      if(n===nonce.current) {
        set(result);
        if (result.kind==="layout") onLayout(result.value);
      }
      else if(result.kind==="video")URL.revokeObjectURL(result.value);
    } catch(e) { if(n===nonce.current) warn(errorMessage(e)); }
  };
  return <div className="studio-stack">
    <label className="studio-file">{name}
      <input type="file" aria-label={name} accept="image/png,image/webp,image/jpeg,video/mp4,video/webm,.txt,.md,.json"
        onChange={e=>{void read(e.target.files?.[0]);e.target.value="";}}/>
    </label>
    {file?.kind==="video" && <video src={file.value} preload="metadata" muted controls/>}
    {file?.kind==="image" && <img alt={name} src={file.value}
      onError={()=>warn("Unreadable image.")} onLoad={e=>onPixels(sample(e.currentTarget))}/>}
    {file?.kind==="notes" && <pre className="studio-code">{file.value}</pre>}
    {file?.kind==="layout" && <div className="studio-note">
      {file.value.items.length} visible nodes · {file.value.width} × {file.value.height}
      <div className="studio-tree">{file.value.items.map((row,i)=><div key={i}>{row.kind} {row.text}</div>)}</div>
    </div>}
    {file && <Button className="button" onClick={()=>void read()}>Clear reference</Button>}
    <ErrorBanner message={error}/>
  </div>;
}

export function VisualComparison() {
  const [left,L]=useState<Pixels>();
  const [right,R]=useState<Pixels>();
  const [reference,ref]=useState<Layout>();
  const [capture,record]=useState<Layout>();
  const {plan}=useStudio();
  const diff=left&&right?difference(left.data,right.data):undefined;
  const layout=reference && capture ? compareLayouts(reference,capture):undefined;
  return <div className="studio-panel studio-stack">
    <strong>Visual references</strong>
    <p className="muted">Compare two screenshots or two layout.json captures. Recordings and notes help with manual review. Files stay in this tab and are cleared when you leave.</p>
    <div className="studio-grid studio-references">
      <Reference name="Authorized reference" onPixels={L} onLayout={ref}/>
      {plan && !right && !capture && <ProjectPreview plan={plan}/>}
      <Reference name="Reconstructed device capture" onPixels={R} onLayout={record}/>
    </div>
    {layout && <div className="studio-stack">
      <strong>{layout.matched} matched · {layout.missing} missing · {layout.added} added</strong>
      <p className="muted">Matched by key or by type and label in reading order. Position and size changes above 1% of the frame are listed. Compared colors on {layout.measured.color} nodes and text size on {layout.measured.fontSize}.</p>
      <div className="studio-tree">{layout.difference.map((item,i)=><div key={i}>{item.name} · {item.changes.join(", ")}</div>)}</div>
    </div>}
    {diff && left && right && <div className="studio-visual-diff">
      <div className="studio-heatmap" aria-label="Screen regions with visual differences">
        {diff.grid.map((amount,i)=><i key={i} style={{opacity:amount/144}}/>)}
      </div>
      <div><strong>{diff.count.toLocaleString()} of {(96*192).toLocaleString()} sampled points differ</strong>
        <p>{left.width} × {left.height} compared with {right.width} × {right.height}</p>
        <span className="muted">Both images are sampled at 96 × 192. Shaded regions have channel changes above 24 of 255. Different dimensions, device themes or system bars affect this measurement. No functional equivalence is inferred.</span>
      </div>
    </div>}
  </div>;
}
