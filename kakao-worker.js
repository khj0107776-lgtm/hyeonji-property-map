// Initial Cloudflare Git integration deployment.
const WORKER = "https://damp-waterfall-fd9f.khj0107776.workers.dev";
const SITE = "https://xn--h49a2pg78b2mgp5b63a878c.kr";
const ORIGINS = new Set([SITE, "https://www.xn--h49a2pg78b2mgp5b63a878c.kr", "https://khj0107776-lgtm.github.io"]);
const REDIRECT = WORKER + "/kakao/callback";
const TOKEN_KEY = "kakao:tokens:v1";
const PROJECT = "projects/hyunji-8fc9c/databases/(default)";
const TYPES = new Set(["상가", "공장", "토지", "원·투룸", "주택", "아파트", "단기"]);
const utf8 = new TextEncoder();
const headers = {"Cache-Control":"no-store","Referrer-Policy":"no-referrer","X-Content-Type-Options":"nosniff"};
const cookie = "hyeonji_oauth";
const clearCookie = cookie+"=; HttpOnly; Secure; SameSite=Lax; Path=/kakao/callback; Max-Age=0";
let refreshPromise;

function page(message="", status=200, extra={}) {
  return new Response(`<!doctype html><html lang="ko"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>현지매물지도 카카오 알림</title>
<style>body{font:16px system-ui,sans-serif;max-width:460px;margin:48px auto;padding:20px;color:#172c21}input,button{box-sizing:border-box;width:100%;padding:13px;margin-top:10px;font-size:16px;border-radius:8px;border:1px solid #bbb}button{background:#fae100;border:0;font-weight:700;cursor:pointer}.msg{padding:12px;background:#edf5ef}</style>
<h1>현지매물지도 카카오 알림</h1><p>관리자 전용 연결 및 테스트 · 보안 설정을 확인한 후 인증합니다.</p>${message ? '<p class="msg">'+message+'</p>' : ""}
<form method="post" action="/kakao/connect"><label for="setupKey">등록한 설정 비밀번호</label><input id="setupKey" name="setupKey" type="password" required autocomplete="current-password"><button>카카오톡 연결</button><button formaction="/kakao/test">테스트 알림 보내기</button></form></html>`,{
    status,headers:{...headers,"Referrer-Policy":"same-origin","Content-Type":"text/html; charset=utf-8","Content-Security-Policy":"default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",...extra}
  });
}
function json(data,status=200,origin="") {
  return new Response(JSON.stringify(data),{status,headers:{...headers,"Content-Type":"application/json; charset=utf-8",...(ORIGINS.has(origin)?{"Access-Control-Allow-Origin":origin,"Vary":"Origin"}:{})}});
}
async function readBody(req,max) {
  if(Number(req.headers.get("Content-Length"))>max) throw new Error("body_limit");
  const reader=req.body?.getReader(),decoder=new TextDecoder();
  if(!reader) return "";
  let size=0,text="";
  while(true){
    const {done,value}=await reader.read();
    if(done) break;
    size+=value.length;
    if(size>max){await reader.cancel();throw new Error("body_limit");}
    text+=decoder.decode(value,{stream:true});
  }
  return text+decoder.decode();
}
async function sameSecret(a,b) {
  if(typeof a!=="string"||typeof b!=="string")return false;
  const [x,y]=await Promise.all([crypto.subtle.digest("SHA-256",utf8.encode(a)),crypto.subtle.digest("SHA-256",utf8.encode(b))]);
  const aa=new Uint8Array(x),bb=new Uint8Array(y);
  let diff=0; for(let i=0;i<aa.length;i++)diff|=aa[i]^bb[i];
  return diff===0;
}
async function signState(payload,key) {
  const k=await crypto.subtle.importKey("raw",utf8.encode(key),{name:"HMAC",hash:"SHA-256"},false,["sign"]);
  return [...new Uint8Array(await crypto.subtle.sign("HMAC",k,utf8.encode(payload)))].map(b=>b.toString(16).padStart(2,"0")).join("");
}
async function validState(state,req,key) {
  if(!state||!/^[-0-9a-f]+\.\d{13}\.[0-9a-f]{64}$/.test(state))return false;
  const [,time,sig]=state.split(".");
  const age=Date.now()-Number(time);
  if(age<0||age>600000)return false;
  const fromCookie=(req.headers.get("Cookie")||"").split(";").map(x=>x.trim()).find(x=>x.startsWith(cookie+"="))?.slice(cookie.length+1);
  if(!await sameSecret(state,fromCookie))return false;
  return sameSecret(sig,await signState(state.slice(0,state.lastIndexOf(".")),key));
}
async function tokenRequest(env,params) {
  const r=await fetch("https://kauth.kakao.com/oauth/token",{
    method:"POST",headers:{"Content-Type":"application/x-www-form-urlencoded"},
    body:new URLSearchParams({...params,client_id:env.KAKAO_REST_API_KEY,client_secret:env.KAKAO_CLIENT_SECRET}),signal:AbortSignal.timeout(12000)
  });
  const data=await r.json().catch(()=>({}));
  if(!r.ok||!data.access_token||!Number.isFinite(data.expires_in))throw new Error("kakao_token_"+r.status);
  return data;
}
async function storeToken(env,data,old={}) {
  const t={access_token:data.access_token,refresh_token:data.refresh_token||old.refresh_token,expiresAt:Date.now()+data.expires_in*1000};
  if(!t.refresh_token)throw new Error("no_refresh_token");
  await env.KAKAO_KV.put(TOKEN_KEY,JSON.stringify(t));
  return t;
}
async function getToken(env,force=false) {
  const t=await env.KAKAO_KV.get(TOKEN_KEY,"json");
  if(!t?.refresh_token)throw new Error("not_connected");
  if(!force&&t.access_token&&t.expiresAt>Date.now()+60000)return t.access_token;
  if(!refreshPromise)refreshPromise=(async()=>storeToken(env,await tokenRequest(env,{grant_type:"refresh_token",refresh_token:t.refresh_token}),t))();
  try{return (await refreshPromise).access_token;}finally{refreshPromise=undefined;}
}
async function sendMemo(env,test=false) {
  const template={object_type:"text",text:test?"현지매물지도 카카오톡 연결 테스트입니다.":"🔔 현지매물지도에 새로운 매물 접수가 들어왔습니다. 관리자 화면에서 확인해 주세요.",link:{web_url:SITE+"/",mobile_web_url:SITE+"/"},button_title:"매물지도 확인"};
  async function send(token){
    return fetch("https://kapi.kakao.com/v2/api/talk/memo/default/send",{
      method:"POST",headers:{Authorization:"Bearer "+token,"Content-Type":"application/x-www-form-urlencoded"},
      body:new URLSearchParams({template_object:JSON.stringify(template)}),signal:AbortSignal.timeout(12000)
    });
  }
  let r=await send(await getToken(env));
  if(r.status===401)r=await send(await getToken(env,true));
  const d=await r.json().catch(()=>({}));
  if(!r.ok||d.result_code!==0)throw new Error("kakao_send_"+r.status+(Number.isInteger(d.code)?"_"+d.code:""));
}
async function submit(req,env,origin,ctx) {
  if(!ORIGINS.has(origin))return json({error:"origin"},403);
  if(!env.INQUIRY_IP_RATE||!env.INQUIRY_BURST_RATE||!env.KAKAO_KV)return json({error:"not_ready"},503,origin);
  if(!(req.headers.get("Content-Type")||"").startsWith("application/json"))return json({error:"format"},400,origin);
  let d;
  try{d=JSON.parse(await readBody(req,24000));}catch{return json({error:"format"},400,origin);}
  if(!d||typeof d!=="object"||Array.isArray(d))return json({error:"format"},400,origin);
  const fields={};
  for(const [k,max] of Object.entries({name:100,phone:40,type:30,address:300,description:4000})){
    if(typeof d[k]!=="string"||d[k].length>max)return json({error:"fields"},400,origin);
    fields[k]={stringValue:d[k].trim()};
  }
  if(!fields.name.stringValue||!fields.phone.stringValue||!fields.description.stringValue||
     !TYPES.has(fields.type.stringValue)||!/^[0-9+() -]{7,40}$/.test(fields.phone.stringValue)||
     typeof d.id!=="string"||!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(d.id)||
     (d.website!=null&&d.website!==""))
    return json({error:"fields"},400,origin);
  // Limit automated/repeated requests before touching Firestore or Kakao.
  const ip=req.headers.get("CF-Connecting-IP")||"unknown";
  const [ipLimit,burstLimit]=await Promise.all([env.INQUIRY_IP_RATE.limit({key:ip}),env.INQUIRY_BURST_RATE.limit({key:"inquiry"})]);
  if(!ipLimit.success||!burstLimit.success)return json({error:"rate_limited"},429,origin);
  if(env.TURNSTILE_SECRET_KEY){
    if(typeof d.turnstileToken!=="string"||!d.turnstileToken||d.turnstileToken.length>2048)return json({error:"verification"},403,origin);
    const check=await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify",{
      method:"POST",headers:{"Content-Type":"application/json"},
      body:JSON.stringify({secret:env.TURNSTILE_SECRET_KEY,response:d.turnstileToken,remoteip:ip}),signal:AbortSignal.timeout(10000)
    });
    const v=await check.json();
    if(!check.ok||!v.success||v.action!=="inquiry"||v.hostname!==new URL(origin).hostname)return json({error:"verification"},403,origin);
  }
  const db=await fetch("https://firestore.googleapis.com/v1/"+PROJECT+"/documents:commit",{
    method:"POST",headers:{"Content-Type":"application/json"},
    body:JSON.stringify({writes:[{update:{name:PROJECT+"/documents/inquiries/r-"+d.id,fields},currentDocument:{exists:false},updateTransforms:[{fieldPath:"createdAt",setToServerValue:"REQUEST_TIME"}]}]}),signal:AbortSignal.timeout(12000)
  });
  if(!db.ok){
    const e=await db.json().catch(()=>({}));
    if(e.error?.status==="ALREADY_EXISTS")return json({saved:true,duplicate:true,alerted:null},200,origin);
    console.warn("inquiry_save_failed",db.status);
    return json({error:"save_failed"},502,origin);
  }
  // Customer details remain in Firestore; the Kakao message is generic.
  let alerted=true;
  try{const sending=sendMemo(env);ctx?.waitUntil(sending.catch(()=>{}));await sending;}catch(e){alerted=false;console.warn("inquiry_alert_failed",e.message);}
  return json({saved:true,alerted},200,origin);
}

/* Administrator-requested reading of the public structured Daangn listing.
   Never accept an arbitrary URL, credentials to Daangn, or write Firestore here. */
const DETAIL_FIREBASE_KEY = "AIzaSyAC9YI78OLAKD4KJNJZTT6KRrhevG5GpVM";
const DETAIL_ADMIN_EMAIL = "khj0107776@gmail.com";
const DETAIL_LABELS=["매물번호","사용승인일 (연식)","사용승인일","방향","입주 가능일","입주가능일","입주 시기","총 주차 대수","주차 대수","방/욕실 수","욕실 수","층","층수","건축물 용도","관리비","엘리베이터","승강기","전용면적","대지면적"];
async function daangnDetails(req,env,origin){
  if(!ORIGINS.has(origin))return json({error:"origin"},403);
  if(!env.DETAIL_RATE)return json({error:"not_ready"},503,origin);
  if(!(req.headers.get("Content-Type")||"").startsWith("application/json"))return json({error:"format"},400,origin);
  let d;try{d=JSON.parse(await readBody(req,16000));}catch{return json({error:"format"},400,origin);}
  if(!d||typeof d.id!=="string"||!/^\d{1,20}$/.test(d.id)||typeof d.idToken!=="string"||d.idToken.length>12000)return json({error:"format"},400,origin);
  let stage="rate";try{
  const limit=await env.DETAIL_RATE.limit({key:req.headers.get("CF-Connecting-IP")||"unknown"});
  if(!limit.success)return json({error:"rate_limited"},429,origin);
  stage="identity";const verify=await fetch("https://identitytoolkit.googleapis.com/v1/accounts:lookup?key="+encodeURIComponent(DETAIL_FIREBASE_KEY),{
    method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({idToken:d.idToken}),signal:AbortSignal.timeout(10000)
  });
  if(!verify.ok)return json({error:"auth"},401,origin);
  const account=(await verify.json()).users?.[0];
  if(!account||account.email!==DETAIL_ADMIN_EMAIL||!account.emailVerified||account.disabled)return json({error:"auth"},403,origin);
  stage="source";let src=await fetch("https://realty.daangn.com/articles/"+d.id,{
    method:"GET",redirect:"manual",headers:{"Accept":"text/html","Accept-Language":"ko-KR,ko;q=0.9"},signal:AbortSignal.timeout(15000)
  });
  if(src.status>=300&&src.status<400){const u=new URL(src.headers.get("location"),src.url);if(u.origin==="https://realty.daangn.com"&&u.pathname.replace(/\/$/,"")==="/articles/"+d.id)src=await fetch(u.href,{redirect:"manual",signal:AbortSignal.timeout(15000)});}
  stage="parse";if(!src.ok||!(src.headers.get("Content-Type")||"").includes("text/html"))return json({error:"source_unavailable",status:src.status},502,origin);
  const raw=Object.create(null);
  let rewriter=new HTMLRewriter();
  for(const label of DETAIL_LABELS){
    rewriter=rewriter.on("#information [data-guide-row="+JSON.stringify(label)+"] > div",{
      element(){raw[label]="";},
      text(chunk){if((raw[label]||"").length<1500)raw[label]=(raw[label]||"")+chunk.text;}
    });
  }
  const stream=rewriter.transform(src).body;
  const reader=stream.getReader();let bytes=0;
  while(true){const {done,value}=await reader.read();if(done)break;bytes+=value.byteLength;if(bytes>5000000){await reader.cancel();return json({error:"source_too_large"},502,origin);}}
  const rows={};
  for(const label of DETAIL_LABELS){const v=(raw[label]||"").replace(/\s+/g," ").replace(/\s*상세보기\s*$/,"").trim();if(v)rows[label]=v;}
  if(rows["매물번호"]!==d.id||Object.keys(rows).length<2)return json({error:"source_unavailable"},502,origin);
  return json({id:d.id,rows},200,origin);}catch(e){return json({error:"detail_"+stage+"_"+(e.name==="TimeoutError"?"timeout":"failed")},502,origin);}
}

export default {
  async fetch(req,env,ctx) {
    const u=new URL(req.url),path=u.pathname,method=req.method,origin=req.headers.get("Origin")||"";
    if((path==="/submit"||path==="/daangn/details")&&method==="OPTIONS"){
      if(!ORIGINS.has(origin))return json({error:"origin"},403);
      return new Response(null,{status:204,headers:{"Access-Control-Allow-Origin":origin,"Access-Control-Allow-Methods":"POST, OPTIONS","Access-Control-Allow-Headers":"Content-Type","Vary":"Origin","Access-Control-Max-Age":"600"}});
    }
    try{
      if(path==="/submit"&&method==="POST")return await submit(req,env,origin,ctx);
      if(path==="/daangn/details"&&method==="POST")return await daangnDetails(req,env,origin);
      if(path==="/health"&&method==="GET")return json({daangnDetails:!!env.DETAIL_RATE,ready:!!(env.INQUIRY_IP_RATE&&env.INQUIRY_BURST_RATE&&env.KAKAO_KV&&env.KAKAO_REST_API_KEY&&env.KAKAO_CLIENT_SECRET)},200,origin);
      if(path==="/"&&method==="GET")return page(u.searchParams.get("connected")==="1"?"카카오 인증 연결이 완료되었습니다. 위에서 설정 비밀번호를 입력하고 테스트 알림을 보내세요.":"");
      if(u.origin!==WORKER)return page("실제 Worker 주소에서 연결해 주세요.",400);
      if(!env.KAKAO_KV)return page("저장 공간 KAKAO_KV 연결이 누락되었습니다.",503);
      if(!env.KAKAO_REST_API_KEY)return page("KAKAO_REST_API_KEY 설정이 누락되었습니다.",503);
      if(!env.KAKAO_CLIENT_SECRET)return page("KAKAO_CLIENT_SECRET 설정이 누락되었습니다.",503);
      if(!env.KAKAO_SETUP_KEY)return page("KAKAO_SETUP_KEY 설정이 누락되었습니다.",503);
      if(env.KAKAO_SETUP_KEY.length<24)return page("설정 비밀번호가 24자 미만입니다. Cloudflare에서 24자 이상으로 다시 설정해 주세요.",503);
      if((path==="/kakao/connect"||path==="/kakao/test")&&method==="POST"){
        if(origin!==WORKER||!(req.headers.get("Content-Type")||"").startsWith("application/x-www-form-urlencoded"))
          return page("허용되지 않은 요청입니다.",403);
        const key=new URLSearchParams(await readBody(req,4096)).get("setupKey");
        if(!await sameSecret(key,env.KAKAO_SETUP_KEY))return page("설정 비밀번호를 확인해 주세요.",403);
        if(path==="/kakao/test"){
          try{await sendMemo(env,true);return page("테스트 카카오톡 알림을 보냈습니다. 나와의 채팅방을 확인해 주세요.");}
          catch(e){return page("테스트 실패: "+(e.message.match(/^(kakao_(?:token|send)_\d+(?:_-?\d+)?|not_connected|no_refresh_token)$/)?.[0]||"연결 또는 네트워크 오류"),502);}
        }
        const payload=crypto.randomUUID()+"."+Date.now();
        const state=payload+"."+await signState(payload,env.KAKAO_SETUP_KEY);
        const login=new URL("https://kauth.kakao.com/oauth/authorize");
        login.search=new URLSearchParams({client_id:env.KAKAO_REST_API_KEY,redirect_uri:REDIRECT,response_type:"code",scope:"talk_message",state}).toString();
        const href=login.toString().replace(/&/g,"&amp;").replace(/"/g,"&quot;");
        return new Response(`<!doctype html><html lang="ko"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>카카오 인증 계속</title><style>body{font:16px system-ui,sans-serif;max-width:460px;margin:48px auto;padding:20px;color:#172c21}a{display:block;padding:16px;text-align:center;background:#fae100;border-radius:8px;color:#172c21;font-weight:700;text-decoration:none}</style><h1>비밀번호 확인 완료</h1><p>아래 버튼을 눌러 카카오 계정 인증을 진행하세요.</p><a href="${href}" rel="noreferrer">카카오 계정 인증 계속</a></html>`,{status:200,headers:{...headers,"Content-Type":"text/html; charset=utf-8","Content-Security-Policy":"default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'","Set-Cookie":cookie+"="+state+"; HttpOnly; Secure; SameSite=Lax; Path=/kakao/callback; Max-Age=600"}});
      }
      if(path==="/kakao/callback"&&method==="GET"){
        if(!await validState(u.searchParams.get("state"),req,env.KAKAO_SETUP_KEY)||!u.searchParams.get("code"))
          return page("인증이 취소되었거나 만료됐습니다. 다시 연결해 주세요.",400,{"Set-Cookie":clearCookie});
        try{
          await storeToken(env,await tokenRequest(env,{grant_type:"authorization_code",redirect_uri:REDIRECT,code:u.searchParams.get("code")}));
          return new Response(null,{status:303,headers:{...headers,Location:WORKER+"/?connected=1","Set-Cookie":clearCookie}});
        }catch(e){return page("카카오 연결 실패. REST API 키, 시크릿 및 Redirect URI를 확인해 주세요.",502,{"Set-Cookie":clearCookie});}
      }
      return json({error:"not_found"},404,origin);
    }catch(e){
      console.warn("worker_request_failed");
      return (path==="/submit"||path==="/daangn/details")?json({error:"server_error"},503,origin):page("요청을 처리하지 못했습니다. 잠시 후 다시 시도해 주세요.",503);
    }
  }
};
