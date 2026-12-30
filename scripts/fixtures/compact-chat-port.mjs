/** Capture-only local synthetic chat host. The actual browser refusals are
 * checked before installing and again after cold reload; no inference or provider. */
export const CHAT_FIXTURE = Object.freeze({
  title: "Synthetic Chat Geometry", chapter: "The Ferry",
  prompt: "Synthetic draft line one.\nSecond draft line.",
  answer: "Synthetic response received. The harbor remains quiet.",
  threadId: "thread_chatqa0001", turnId: "turn_chatqa0001",
  at: "2026-12-29T12:00:00.000Z",
  messages: Object.freeze(Array.from({length: 12}, (_, index) => Object.freeze({
    id: "msg_chatqa" + String(index).padStart(4, "0"), role: index % 2 ? "assistant" : "user", mode: "discuss",
    parts: Object.freeze([Object.freeze({type:"text",text:(index % 2 ? "Synthetic reply " : "Synthetic question ") + (index + 1) + ". The ferry lantern is visible above the harbor."})]),
    createdAt:"2026-12-29T12:00:00.000Z"
  })))
});

export function installCompactChatPort({bookId, chapterId, fixture}) {
  const studio=window.studio;
  if(!studio||studio.platform!=="web"||window.compactChatFixture||
      !/^book_[A-Za-z0-9-]{6,}$/.test(bookId)||!/^ch_[A-Za-z0-9-]{6,}$/.test(chapterId)||
      fixture.threadId!=="thread_chatqa0001"||fixture.turnId!=="turn_chatqa0001"||
      fixture.prompt!=="Synthetic draft line one.\nSecond draft line."||fixture.answer!=="Synthetic response received. The harbor remains quiet."||
      !Array.isArray(fixture.messages)||fixture.messages.length!==12||fixture.at!=="2026-12-29T12:00:00.000Z"||
      !fixture.messages.every((m,index)=>m.id==="msg_chatqa"+String(index).padStart(4,"0")&&
        m.role===(index%2?"assistant":"user")&&m.mode==="discuss"&&m.createdAt===fixture.at&&
        Array.isArray(m.parts)&&m.parts.length===1&&m.parts[0].type==="text"&&
        m.parts[0].text===(index%2?"Synthetic reply ":"Synthetic question ")+(index+1)+". The ferry lantern is visible above the harbor."))throw new Error("fixture admission");
  const real=studio.agent;
  if(!real||typeof real.threads?.list!=="function"||typeof real.threads?.read!=="function"||
      typeof real.start!=="function"||typeof real.stop!=="function"||typeof real.onEvent!=="function")throw new Error("fixture missing");
  const clone=value=>structuredClone(value),ok=data=>({ok:true,data:clone(data)});
  const calls={list:0,read:0,start:0,stop:0,refused:0},events=[],listeners=new Set();
  const deny=()=>{calls.refused++;return {ok:false,error:{code:"invalid",message:"Synthetic chat fixture refused."}};};
  let phase="idle";
  const thread={schemaVersion:1,id:fixture.threadId,bookId,title:"Synthetic saved conversation",createdAt:fixture.at,
    updatedAt:fixture.at,messages:clone(fixture.messages),checkpointTurns:[],plans:[]};
  const expectedHistory=fixture.messages.map(m=>({role:m.role,text:m.parts[0].text}));
  const summary={id:thread.id,title:thread.title,createdAt:thread.createdAt,updatedAt:thread.updatedAt,
    messageCount:thread.messages.length,preview:expectedHistory.at(-1).text};
  const emit=event=>{
    if(!listeners.size||listeners.size>16||events.length>=4)throw new Error("fixture listener");
    events.push(event.type);for(const listener of [...listeners])listener(clone(event));
  };
  const threads=Object.freeze({...real.threads,
    list:async id=>{if(id!==bookId||calls.list>=4)return deny();calls.list++;return ok([summary]);},
    read:async(id,threadId)=>{if(id!==bookId||threadId!==thread.id||calls.read>=4)return deny();calls.read++;return ok({thread,planRuntime:null});},
    fork:deny,remove:deny,rename:deny,branch:deny
  });
  const port=Object.freeze({...real,threads,
    start:async request=>{
      if(phase!=="idle"||calls.start!==0||!request||request.bookId!==bookId||request.chapterId!==chapterId||
        request.threadId!==thread.id||request.prompt!==fixture.prompt||request.mode!=="discuss"||
        Object.keys(request).sort().join(",")!=="bookId,chapterId,history,mode,prompt,threadId"||
        JSON.stringify(request.history)!==JSON.stringify(expectedHistory))return deny();
      calls.start++;phase="acknowledged";return ok({turnId:fixture.turnId,threadId:thread.id,mode:"discuss"});
    },
    stop:async id=>{if(phase!=="streaming"||id!==fixture.turnId||calls.stop!==0)return deny();calls.stop++;phase="stop-requested";return ok(null);},
    onEvent:listener=>{if(typeof listener!=="function"||listeners.size>=16)throw new Error("fixture subscription");listeners.add(listener);return()=>listeners.delete(listener);},
    approve:deny,undoLast:deny
  });
  studio.agent=port;
  if(studio.agent!==port)throw new Error("fixture binding");
  Object.defineProperty(window,"compactChatFixture",{configurable:false,value:Object.freeze({
    advance(action){
      if(action==="stream"&&phase==="acknowledged"){phase="streaming";emit({type:"text",turnId:fixture.turnId,delta:fixture.answer});}
      else if(action==="terminal"&&phase==="stop-requested"){emit({type:"stopped",turnId:fixture.turnId,changed:0,undoAvailable:false});phase="stopped";}
      else throw new Error("fixture transition");
    },
    snapshot(){return clone({phase,calls,events,listenerCount:listeners.size,
      originalOtherPorts:studio.platform==="web"&&studio.agent===port&&port.ambient===real.ambient&&
        port.status===real.status&&port.bridge===real.bridge&&port.setSettings===real.setSettings});}
  })});
}
