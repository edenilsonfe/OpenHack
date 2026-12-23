import { z } from "zod";
import { digest } from "../../shared/android-artifacts";
import { key, totals } from "../../shared/mobile/application-ir";
import { deviceCoverage, deviceReceipt, deviceRequest, matchesPlan } from "../../shared/mobile/device";
import { deviceExamples } from "./device";
import { buildRequest, selection, validationRequest, type Plan } from "../../shared/mobile/reconstruction";
import { compilerPayload, projectArchive, recoveryReport } from "../../core/mobile/project-generator";
import { InvalidPlan, planApplication, preview } from "../../core/mobile/reconstruction";
import { compareScenarios } from "../../core/mobile/validation";
import { exportSelection, inspectSelection } from "../../core/mobile/selection-file";
import { UploadError } from "../mobile-uploads";
import type { MobileRoute } from "./analysis";

const previewRequest=z.object({id:key,revision:digest}).strict();
const storedChecks=z.object({created:z.string().datetime(),request:validationRequest}).strict();

export async function reconstructionRoute(ctx:MobileRoute):Promise<Response|undefined> {
  const match=ctx.path.match(/^\/api\/mobile\/([0-9a-f]{64})\/(preview|reconstruction\/(?:plan|build|selection)|validation(?:\/android(?:\/cancel)?)?|coverage|report)$/);
  if (!match) return;
  const {json,read,headers,uploads,signal,method,mobile}=ctx;
  const id=match[1]!, action=match[2]!, store=mobile.analysis.store;
  const post=method==="POST";
  if (post ? !["reconstruction/plan","reconstruction/build","reconstruction/selection","validation","validation/android","validation/android/cancel"].includes(action)
    : method!=="GET" || action==="reconstruction/build" || action.endsWith("/cancel")) throw new UploadError(405,"Method not allowed.");
  const body=post ? await read() : undefined;
  if (action==="validation/android/cancel") {
    const {job}=z.object({job:z.string().uuid()}).strict().parse(body);
    uploads.lab.cancel(id,job);
    return json(uploads.lab.status(id));
  }
  if (!post && action==="validation/android") {
    await mobile.get(id);
    return json(uploads.lab.status(id));
  }
  async function handle() {
    signal.throwIfAborted();
    await mobile.get(id);
    const ir=await store.manifest(id);
    if (!ir) throw new UploadError(404,"Analyze this build first.");
    if (post && action==="reconstruction/selection") {
      return json(inspectSelection(ir,await store.graph(ir),body));
    }
    if (action==="preview") {
      const input=previewRequest.parse(Object.fromEntries(ctx.url.searchParams));
      if (ir.revision!==input.revision) throw new UploadError(409,"Refresh this screen.");
      const graph=await store.graph(ir);
      const row=graph.items.get(input.id);
      if (!row?.view) throw new UploadError(404,"There is no screen preview for this record.");
      const images:Record<string,string>={};
      const {controls,truncated,sites}=preview(graph,row,true,images);
      return json({id:row.id,revision:ir.revision,controls,truncated,images,sites});
    }
    const checks=async(plan:Plan)=>{
      const parsed=storedChecks.safeParse(await store.record(id,"validation"));
      if (!parsed.success || parsed.data.request.fingerprint!==plan.fingerprint) return;
      return {...compareScenarios(plan,parsed.data.request), created:parsed.data.created};
    };
    if (!post) {
      const saved=selection.safeParse(await store.record(id,"draft"));
      const choice=saved.success && saved.data.revision===ir.revision ? saved.data : undefined;
      const plan=choice ? planApplication(ir,await store.graph(ir),choice) : undefined;
      const validation=plan ? await checks(plan) : undefined;
      if (action==="reconstruction/selection") {
        if (!choice || !plan) throw new UploadError(409,"Generate a project plan before exporting.");
        return json(exportSelection(plan,choice,validation));
      }
      const receipt=deviceReceipt.safeParse(plan && await store.record(id,"device"));
      const device=plan && receipt.success && matchesPlan(receipt.data.report,plan)
        ? {...receipt.data,coverage:deviceCoverage(receipt.data.report,plan)}:undefined;
      if (action==="reconstruction/plan") return json({selection:choice,plan,validation,device});
      if (action==="validation") return json({validation,device});
      if (action==="coverage") return json({identified:totals(ir),coverage:validation?.coverage??plan?.coverage,emulator:device?.coverage});
      return json({...recoveryReport(ir,plan,validation),device});
    }
    if (action==="reconstruction/plan") {
      const choice=selection.parse(body);
      const plan=planApplication(ir,await store.graph(ir),choice);
      const validation=await checks(plan);
      signal.throwIfAborted();
      await store.record(id,"draft",choice);
      return json({plan,selection:choice,validation});
    }
    const request=action==="validation" ? validationRequest.parse(body) : action==="validation/android" ?
      deviceRequest.parse(body) : buildRequest.parse(body);
    const saved=selection.safeParse(await store.record(id,"draft"));
    if (!saved.success || JSON.stringify(saved.data)!==JSON.stringify(request.selection))
      throw new UploadError(409,"The saved selection changed. Generate a plan before continuing.");
    const plan=planApplication(ir,await store.graph(ir),saved.data);
    if (plan.fingerprint!==request.fingerprint) throw new UploadError(409,"Review this project again before continuing.");
    if ("cases" in request) {
      const validation=compareScenarios(plan,request);
      signal.throwIfAborted();
      await store.record(id,"validation",{created:validation.created,request});
      return json({validation});
    }
    const device="installOnEmulator" in request?request:undefined;
    if (device) uploads.lab.ready(device.session);
    const examples=device && deviceExamples(plan,await checks(plan),device);
    const apk=!!device || ("format" in request && request.format==="apk");
    let result:Buffer;
    if (apk) {
      const payload=compilerPayload(plan);
      ctx.timeout();
      try {
        result=await mobile.compileApplication(payload,signal);
        if (result.length<4 || result.length>24*1024*1024 || result.readUInt32LE(0)!==0x04034b50) throw new Error();
      } catch {
        if (signal.aborted) throw new UploadError(409,"Build cancelled.");
        throw new UploadError(503,"Build failed. Check Docker and the matching openhack-mobile-app:1 runtime. Project export remains available.");
      }
    } else result=projectArchive(ir,plan,await checks(plan));
    signal.throwIfAborted();
    if (device && examples) uploads.lab.start(store,plan,result,device.session,examples);
    headers.set("Content-Type",apk ? "application/vnd.android.package-archive":"application/zip");
    headers.set("Content-Disposition",'attachment; filename="openhack-app-'+id.slice(0,12)+'-'+plan.target+(apk?'.apk':'.zip')+'"');
    headers.set("X-OpenHack-Plan",plan.fingerprint);
    return new Response(new Uint8Array(result),{headers});
  }
  try { return await (post ? uploads.exclusive(handle) : handle()); }
  catch(e) {
    if (e instanceof InvalidPlan) throw new UploadError(400,e.message);
    throw e;
  }
}
