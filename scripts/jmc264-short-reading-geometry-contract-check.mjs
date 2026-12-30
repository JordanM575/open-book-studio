/** Admission-only regression: a sentinel evaluator never measures or mutates DOM.
 * Old capture whitelists remain closed; the short Reading wrapper has its own
 * exact matrix. A reached sentinel is not a geometry or browser qualification.
 */
import assert from "node:assert/strict";
import { measureJmc251Header, measureJmc264ShortReadingHeader } from "./jmc251-header-geometry.mjs";
import { measureFloatingAgentOverlay, measureJmc264ShortReadingOverlay } from "./floating-agent-overlay-geometry.mjs";

const original = [[320,568],[393,852],[568,320],[844,390],[744,1133],[1440,900]];
const shortReading = [[568,320],[844,390],[480,320],[480,280],[568,260],[844,320]];
const newOnly = shortReading.filter(([w,h]) => !original.some(([a,b]) => a===w && b===h));
const oldOnly = original.filter(([w,h]) => !shortReading.some(([a,b]) => a===w && b===h));
const headerFacts = {
  theme:"light",state:"idle",replace:"absent",micLabel:"Start dictation",chapterLabel:"Chapter 1",
  wordLabel:"292 words",lineLabel:"24 lines",title:"The Ferry",firstLine:"The ferry crossed.",secondLine:"The lantern burned.",
  notice:null,status:null,receipt:null,fixtureDigest:"a".repeat(64),commit:"b".repeat(40),
  layout:"candidate",frame:"top",requireTop:true,scrollFrom:null
};
const overlayFacts = {
  theme:"light",state:"idle-avatar",firstLine:"The ferry crossed.",secondLine:"The lantern burned.",
  explicitBubbleOpen:false,editorComposing:false,collapseAllowed:false,collapseBlockedText:null,
  proseOverlapReceipt:"none",messages:{human:[],assistant:[],status:[]},menuToggleAvailable:false,menuExpanded:false,
  readingToggleLabel:null,composerAvailable:false,sendAvailable:false,eligibleStops:[]
};
// No selector is read: the evaluator is a sentinel, not a browser or mock DOM.
const names=["avatarPortal","bubblePortal","avatarSurface","avatarButton","bubbleSurface","humanMessage",
  "assistantMessage","statusMessage","bubbleClose","bubbleMove","collapseBlocked","legacyFlow","listeningStop",
  "turnStop","readingStop","retryListeningStop","retryTurnStop","menuToggle","readingToggle","composer","send"];
const contract=Object.fromEntries(names.map(name=>[name,"[data-admission-sentinel]"]));
async function check(measure,kind,size,allowed,overrides={}){
  const [width,height]=size;
  const expected={...(kind==="header"?headerFacts:overlayFacts),width,height,...overrides};
  const sentinel=new Error("admission evaluator reached");
  let calls=0;
  const page={evaluate(callback,payload){
    calls++;
    assert.equal(typeof callback,"function");
    const ultra=measure===(kind==="header"?measureJmc264ShortReadingHeader:measureJmc264ShortReadingOverlay)&&
      ((width===480&&height===280)||(width===568&&height===260));
    const observed=kind==="header"?payload:payload.expected;
    if(kind==="overlay")assert.equal(payload.contract,contract);
    if(ultra)assert.deepEqual(observed,{...expected,ordinaryUltra:true});
    else assert.equal(observed,expected);
    throw sentinel;
  }};
  const invoke=()=>kind==="header"?measure(page,expected):measure(page,contract,expected);
  if(allowed)await assert.rejects(invoke,error=>error===sentinel);
  else await assert.rejects(invoke,error=>error instanceof Error&&error!==sentinel&&
    error.message===(kind==="header"?"invalid JMC251 capture case":"invalid overlay capture case"));
  assert.equal(calls,allowed?1:0);
}
for(const [oldView,shortView,kind] of [
  [measureJmc251Header,measureJmc264ShortReadingHeader,"header"],
  [measureFloatingAgentOverlay,measureJmc264ShortReadingOverlay,"overlay"]
]){
  for(const size of original)await check(oldView,kind,size,true);
  for(const size of newOnly)await check(oldView,kind,size,false);
  for(const size of shortReading)await check(shortView,kind,size,true);
  for(const size of [...oldOnly,[481,320],[568,321],[0,320]])await check(shortView,kind,size,false);
  await check(shortView,kind,shortReading[0],false,{theme:"unknown"});
  await check(shortView,kind,shortReading[0],false,{state:"unknown"});
}
console.log("Short Reading geometry admission contract verified; no DOM measurement performed.");
