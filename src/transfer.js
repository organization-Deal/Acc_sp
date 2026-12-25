import {snapshot,people,financeStage,checkedStage,fingerprint,textOf,digest,api,SUMMARY,recordsPath,isTestVoucher} from './finance.js';
import {downloadBitableAttachment} from './attachment-pdf.js';
import {matchOCR} from './match.js';
import {uploadBytesToBitable,downloadMediaByToken} from './lark.js';
import {CFG} from './config.js';
import {historicalUrgentVoucher} from './urgent-packet.js';
import {expenseSummary} from './expense-summary.js';
const digits=v=>String(v||'').replace(/\D/g,'');
// Keep visible digits in their original positions: K BIZ also hides the final digit.
export function accountFits(raw,account){
 const mask=String(raw||'').trim().toLowerCase().replace(/[\s-]/g,'').replace(/[*•●×]/g,'x');
 const target=String(account||'').replace(/\D/g,'');
 if(!/^[0-9x]+$/.test(mask)||mask.replace(/x/g,'').length<4||!target)return false;
 if(mask.includes('x'))return mask.length===target.length&&[...mask].every((c,i)=>c==='x'||c===target[i]);
 return mask.length<=target.length&&target.endsWith(mask);
}
export function bankCode(value){
 const v=String(value||'').toUpperCase().replace(/[\s.()_-]/g,'');
 // BANGKOKBANK ends in KBANK after normalization.
 if(/กรุงเทพ|BANGKOKBANK|BBL/.test(v))return 'BBL';
 if(/กสิกร|KASIKORN|KBANK/.test(v))return 'KBANK';
 if(/ไทยพาณิชย์|SIAMCOMMERCIAL|SCB/.test(v))return 'SCB';
 if(/กรุงไทย|KRUNGTHAI|KTB/.test(v)||v==='BT')return 'KTB';
 if(/กรุงศรี|AYUDHYA|BAY/.test(v))return 'BAY';
 if(/ทหารไทย|ธนชาต|TMB|TTB/.test(v))return 'TTB';
 if(/ออมสิน|GSB/.test(v))return 'GSB';
 if(/พร้อมเพย์|PROMPTPAY/.test(v))return 'PROMPTPAY';
 return '';
}
export function payerCompany(o){
 const v=String(o.sender_name||'').toUpperCase().replace(/\s/g,'');
 const ids=[];
 if(/OMNIDASHPAYWALLET|ออมนิแดชเพย์วอลเล/.test(v))ids.push('ODP');
 if(/PROSPERWEALTHYASSET|พรอสเพอร์เวลธี่เอสเซท/.test(v))ids.push('PWA');
 if(/PROSERVICEHOMESOLUTION|โปรเซอร์วิสโฮมโซลูชั่น/.test(v))ids.push('PSH');
 return ids.length===1?ids[0]:'';
}
// A Pay-In slip identifies a biller instead of a destination account.
export function sameBiller(left,right){
 const [a,b]=[left,right].map(value=>String(value||'').normalize('NFC').toLowerCase().replace(/^\s*\d+\s+/,'').replace(/\s+/g,' ').trim());
 const revenue=/^(?:กรมสรรพากร|ภาษีสรรพากร|revenue department)(?:\s*\([^()]+\))?$/;
 return a.length>=4&&b.length>=4&&(a===b||revenue.test(a)&&revenue.test(b));
}
export function slipFits(o,r){
 const payer=payerCompany(o),cid=r.company_id||r.company?.id;
 const fromBank=bankCode(o.recipient_bank),toBank=bankCode(r.bank);
 const documentBill=!!r.paymentInstructions&&!r.account;
 return o.amount!==null&&o.amount!==''&&Number.isFinite(Number(o.amount))&&Number(o.amount)>0&&Math.round(Number(o.amount)*100)===Math.round(r.amount*100)
  &&String(o.currency||'').toUpperCase()===r.currency&&(documentBill?!!payer&&payer===cid&&sameBiller(o.recipient_name,r.name):accountFits(o.recipient_acct_mask||o.recipient_acct,r.account)
  &&(!payer||!cid||payer===cid)&&(!o.recipient_bank||(!!fromBank&&!!toBank&&fromBank===toBank)));
}
export function slipChoices(o,rows,company){return rows.filter(r=>!r.hasSlip&&(!company||r.company_id===company)&&slipFits(o,r));}
export function manualTarget(row){
 return [row.company_id,String(row.name||''),String(row.bank||''),String(row.account||''),Math.round(Number(row.amount)*100),row.currency];
}
export function confirmsTarget(pair,row){
 return Array.isArray(pair.manual)&&row.company_id===pair.company&&JSON.stringify(pair.manual)===JSON.stringify(manualTarget(row));
}
export function reviewSuggestions(o,rows,company){
 if(!company||!o.currency||!(Number(o.amount)>0))return [];
 const raw=String(o.recipient_acct_mask||o.recipient_acct||'');
 const mask=raw.toLowerCase().replace(/[\s-]/g,'').replace(/[*•●×]/g,'x');
 return rows.filter(r=>!r.hasSlip&&r.company_id===company&&r.currency===String(o.currency).toUpperCase()&&
  Math.round(r.amount*100)===Math.round(Number(o.amount)*100)).map(r=>{
  const account=String(r.account||'').replace(/\D/g,'');
  const projected=account.length===mask.length&&/^[x0-9]+$/.test(mask)
   ?[...mask].map((c,i)=>c==='x'?'x':account[i]).join(''):account;
  return r.doc+' · '+r.name+' · '+(r.bank||'')+' · บัญชีในคิว '+(projected||'จ่ายตามเอกสาร');
 });
}
async function saveDraft(owner,d){for(const key of ['draft:'+d.id,'external:draft:'+d.id,'draftHash:'+d.hash])await owner.ctx.storage.put(key,d);}
export async function resumeDrafts(owner,saved){
 const all=new Map();for(const prefix of ['draft:','external:draft:'])for(const [,d] of await owner.ctx.storage.list({prefix})){
  if(d.tableAttachment||d.owner!==saved.recipient||Date.now()-d.at>2*3600000||await owner.ctx.storage.get('paidHash:'+d.hash))continue;
  if(!all.has(d.refKey))all.set(d.refKey,d);
 }
 return [...all.values()].sort((a,b)=>a.at-b.at).slice(-50);
}
async function retainDraftImage(owner,d,image,mime){
 d.imageKey='transfer-image:'+d.id;d.mime=mime;
 await owner.env.KV.put(d.imageKey,image,{expirationTtl:Math.max(60,Math.ceil((d.at+2*3600000-Date.now())/1000))});
}
export async function upgradeDraft(owner,d,image,mime){
 if(await digest(image)!==d.hash)throw Error('ภาพสลิปไม่ตรงกับไฟล์เดิม');
 if(await owner.ctx.storage.get('paidHash:'+d.hash))throw Error('สลิปนี้แนบสำเร็จแล้ว');
 const o=await matchOCR(owner.env,image,mime),ref=String(d.referenceReviewedAt?d.ref:o.ref||'').replace(/\s/g,'');

 if(ref!==d.ref){
  const newKey=ref?'paidRef:'+await digest(ref):'unconfirmed:'+d.hash;
  if(await owner.ctx.storage.get(d.refKey)||await owner.ctx.storage.get(newKey))throw Error('เลขอ้างอิงสลิปถูกใช้งานแล้ว กรุณาตรวจรายการเดิม');
  d.originalOcrRef=d.ref;d.ref=ref;d.refKey=newKey;
 }
 if(d.referenceReviewedAt)o.ref=ref;
 if(d.accountHistory?.length)o.recipient_acct=o.recipient_acct_mask=d.accountHistory.at(-1).to;
 d.ocr=o;d.ocrVersion=3;await retainDraftImage(owner,d,image,mime);await saveDraft(owner,d);return d;
}
export async function reviewDraftReference(owner,id,value,saved,accountMask){
 const d=await owner.ctx.storage.get('draft:'+id)||await owner.ctx.storage.get('external:draft:'+id);
 if(!d||d.owner!==saved.recipient||Date.now()-d.at>2*3600000)throw Error('สลิปหมดอายุ กรุณาอ่านใหม่');
 const ref=String(value||'').trim().replace(/\s/g,'');
 const accountOnly=!ref&&!d.ref&&!!accountMask&&accountMask!==String(d.ocr?.recipient_acct_mask||d.ocr?.recipient_acct||'');
 if((!accountOnly&&!/^[A-Za-z0-9_-]{6,80}$/.test(ref))||/^(null|none)$/i.test(ref))throw Error('กรอกเลขที่รายการตามสลิปให้ครบ');
 const key=accountOnly?'unconfirmed:'+d.hash:'paidRef:'+await digest(ref);
 if(await owner.ctx.storage.get('paidHash:'+d.hash)||await owner.ctx.storage.get(d.refKey)||await owner.ctx.storage.get(key))throw Error('สลิปหรือเลขอ้างอิงถูกใช้แล้ว กรุณาตรวจรายการเดิม');
 if(accountMask!==undefined&&accountMask!==String(d.ocr?.recipient_acct_mask||d.ocr?.recipient_acct||'')){
  const mask=String(accountMask).trim();
  if(!/^[0-9xX×*•● -]{4,32}$/.test(mask)||mask.replace(/\D/g,'').length<4)throw Error('กรอกบัญชีผู้รับตามสลิป คง x ในตำแหน่งที่ปิดไว้');
  d.accountHistory=[...(d.accountHistory||[]),{from:d.ocr?.recipient_acct_mask||d.ocr?.recipient_acct,to:mask,by:saved.recipient,at:Date.now()}];
  d.ocr={...d.ocr,recipient_acct:mask,recipient_acct_mask:mask};
 }
 if(accountOnly){d.refKey=key;await saveDraft(owner,d);return {ok:true,draft:d};}
 d.referenceHistory=[...(d.referenceHistory||[]),{from:d.ref,to:ref,by:saved.recipient,at:Date.now()}];
 d.originalOcrRef??=d.ref;d.ref=ref;d.refKey=key;d.referenceReviewedAt=Date.now();d.ocr={...d.ocr,ref};
 await saveDraft(owner,d);return {ok:true,draft:d};
}
export async function rereadDraft(owner,id,saved,force=false){
 const d=await owner.ctx.storage.get('draft:'+id)||await owner.ctx.storage.get('external:draft:'+id);
 if(!d||d.owner!==saved.recipient||Date.now()-d.at>2*3600000)throw Error('สลิปหมดอายุ กรุณาอ่านใหม่');
 if(await owner.ctx.storage.get('paidHash:'+d.hash))throw Error('สลิปนี้แนบสำเร็จแล้ว');
 let image=d.imageKey?await owner.env.KV.get(d.imageKey):'',mime=d.mime||'image/jpeg';
 if(!image){
  let bytes;try{bytes=new Uint8Array(await downloadMediaByToken(owner.env,d.file));}catch{throw Error('ดึงภาพเดิมไม่ได้ กรุณาเลือกสลิปเดิมเพื่ออ่านใหม่ ระบบจะใช้รายการเดิม');}
  let bin='';for(let i=0;i<bytes.length;i+=32768)bin+=String.fromCharCode(...bytes.subarray(i,i+32768));
  image=btoa(bin);mime=bytes[0]===137?'image/png':bytes[0]===82?'image/webp':'image/jpeg';
 }
 if(force||d.ocrVersion!==3)await upgradeDraft(owner,d,image,mime);
 return {ok:true,draft:d,preview:'data:'+mime+';base64,'+image};
}
export async function portalAuth(owner,k){
 const key=await owner.ctx.storage.get('nonce:'+k), saved=key&&await owner.ctx.storage.get(key);
 if(!saved||!['transfer','test'].includes(saved.stage)||Date.now()-saved.created>7*86400000)throw Error('ลิงก์หมดอายุ เปิดการ์ดล่าสุดในผู้ช่วยบัญชี');
 const p=await people(owner.env);if(saved.recipient!==p.not)throw Error('ไม่มีสิทธิ์');return saved;
}
async function queue(owner,test){return (await snapshot(owner.env)).filter(x=>financeStage(x.r,x.j)===(test?'test':'transfer'));}
function view(x){const f=x.r.fields;return {id:x.r.record_id,requestedAt:Number(f['วันที่สร้าง']||x.r.created_time)||null,doc:textOf(f['เลขใบขอเบิก']),company:x.j.company.name,company_id:x.j.company.id,name:x.j.employee.accountName,bank:x.j.employee.bankName,account:x.j.employee.accountNo,amount:Number(f['ยอดรวม']),currency:x.j.currency,bills:x.j.items.length,summary:expenseSummary(x.j.items,textOf(f['สรุปค่าใช้จ่าย'])),pdf:x.j.approvedPdf,hasSlip:!!f['หลักฐานการโอน']?.length};}
export async function internalTransferRows(owner){return (await queue(owner,false)).map(x=>({...view(x),kind:'internal',source:x}));}
// The owner released this employee's 24 November run as individual vouchers.
function separateNovemberRun(j){
 return j?.employee?.recordId==='recvcZSeG1yESo'&&/^(PWA|PSH)-20261124-[0-9A-F]{8}$/.test(j.docNo);
}
async function payableBeforeSigning(owner,r,j,cache={}){
 const f=r.fields;
 if(financeStage(r,j)!=='waiting'||f.Approve!==true||j.approvedPdf||isTestVoucher(f,j))return false;
 // Recheck both previous review fingerprints on the exact current voucher.
 const beforeApproval={...r,fields:{...f,Approve:false}};
 if(await checkedStage(beforeApproval,j)!=='may')return false;
 const hash=await fingerprint(r,j);
 const tableDecision=await owner.ctx.storage.get('internal:table-approval:'+r.record_id);
 if(tableDecision&&tableDecision.fingerprint===hash&&tableDecision.reviewedAt===Number(f['เวลานอตตรวจผ่าน'])&&
    tableDecision.accountingAt===Number(f['เวลาบัญชีตรวจผ่าน'])&&tableDecision.at>=tableDecision.reviewedAt&&
    !f['ขอแก้ไข']&&!f['หลักฐานการโอน']?.length){
  const actors=cache.approvers??=await people(owner.env);
  if(tableDecision.actor&&[actors.not,actors.may].includes(tableDecision.actor))return true;
 }
 const receipt=textOf(f['หลักฐานส่งให้เมย์']).split(' • ').at(-1);
 if(!receipt)return false;
 const cards=cache.cards??=await owner.ctx.storage.list({prefix:'card:v3:may:'});
 for(const card of cards.values()){
  if(card.message!==receipt||!card.sent)continue;
  const decision=await owner.ctx.storage.get('decision:'+card.nonce+':'+r.record_id);
  if(decision&&decision.actor===card.recipient&&decision.fingerprint===hash&&['accept','accept-all'].includes(decision.action))return true;
 }
 return false;
}
// All unpaid vouchers in the same urgent run must clear review before it becomes payable.
export async function groupedInternalTransfers(owner,all){
 all=all||await snapshot(owner.env);
 const ready=[],groups=new Map(),reviewCache={};
 const dateOf=j=>j?.docNo?.match(/^[^-]+-(\d{8})-/)?.[1];
 const pending=new Set(),payableDates=new Set();
 for(const {r,j} of all){
  if(await payableBeforeSigning(owner,r,j,reviewCache))pending.add(r.record_id);
  const date=dateOf(j);
  if(date&&(pending.has(r.record_id)||financeStage(r,j)==='transfer'))payableDates.add(date);
 }
 const candidates=all.filter(({j})=>payableDates.has(dateOf(j))&&j?.items?.length===1);
 const urgentJobs=new Set(),unknown=[];
 for(const {j} of candidates){
  if(await historicalUrgentVoucher(j.docNo)||await owner.ctx.storage.get('urgent-member:'+j.key))urgentJobs.add(j.key);
  else if(j.items[0].record_id)unknown.push(j);
 }
 for(let i=0;i<unknown.length;i+=100){
  const jobs=unknown.slice(i,i+100);
  const result=await api(owner.env,recordsPath(CFG.T_EXPENSE)+'/batch_get','POST',{record_ids:[...new Set(jobs.map(j=>j.items[0].record_id))]});
  const ids=new Set((result.records||[]).filter(r=>r.fields['สรุปรอบเบิกด่วน']===true).map(r=>r.record_id));
  for(const j of jobs)if(ids.has(j.items[0].record_id)){urgentJobs.add(j.key);await owner.ctx.storage.put('urgent-member:'+j.key,true);}
 }
 for(const x of all){
  const {r,j}=x,pendingSignedPdf=pending.has(r.record_id),stage=pendingSignedPdf?'transfer':financeStage(r,j);
  if(!j||['closed','legacy','test','returned'].includes(stage))continue;
  if(separateNovemberRun(j)){
   if(stage==='transfer'){
    ready.push({...view(x),kind:'internal',source:x,pendingSignedPdf});
   }
   continue;
  }
  const date=dateOf(j),urgent=urgentJobs.has(j.key);
  if(!urgent){if(stage==='transfer')ready.push({...view(x),kind:'internal',source:x,pendingSignedPdf});continue;}
  const e=j.employee||{};
  const key=JSON.stringify([j.company?.id,e.recordId||e.name,e.accountName,e.bankName,e.accountNo,j.currency,date]);
  if(!groups.has(key))groups.set(key,[]);
  groups.get(key).push({x,stage});
 }
 for(const entries of groups.values()){
  if(entries.some(e=>e.stage!=='transfer'))continue;
  const members=entries.map(e=>e.x).sort((a,b)=>a.r.record_id.localeCompare(b.r.record_id));
  const first=members[0],row={...view(first),source:first,kind:'internal',pendingSignedPdf:members.some(x=>pending.has(x.r.record_id))};
  if(members.length>1){
   const identities=await Promise.all(members.map(async x=>[x.r.record_id,await fingerprint(x.r,x.j),x.j.approvedPdf]));
   row.id='urgent-'+await digest(identities);row.members=members;
   row.multiRequest=true;
   row.requestedAt=Math.max(...members.map(x=>Number(x.r.fields['วันที่สร้าง']||x.r.created_time)||0))||null;
   row.amount=members.reduce((sum,x)=>sum+Math.round(Number(x.r.fields['ยอดรวม'])*100),0)/100;
   row.bills=members.reduce((sum,x)=>sum+x.j.items.length,0);
   row.doc='เบิกด่วนรวม '+members.length+' ใบ';
   row.summary=expenseSummary(members.flatMap(x=>x.j.items),'');
   row.hasSlip=members.some(x=>x.r.fields['หลักฐานการโอน']?.length);
  }
  ready.push(row);
 }
 return ready;
}
// Reconcile one directly attached slip per pass, including attachments from earlier runs.
export async function reconcileAttachedSlip(owner,rows,recipient){
 const eligible=rows.filter(row=>row.hasSlip);
 if(!eligible.length)return;
 const storage=owner.ctx.storage,cursor=await storage.get('attached-slip:cursor');
 const row=eligible[(eligible.findIndex(row=>row.id===cursor)+1)%eligible.length];
 await storage.put('attached-slip:cursor',row.id);
 return settleAttachedSlip(owner,row,recipient);
}
export async function settleAttachedSlip(owner,row,recipient,selectedToken){
 const storage=owner.ctx.storage;
 const evidence=(row.members||[row.source]).flatMap(x=>x.r.fields['หลักฐานการโอน']||[]);
 const file=evidence[0]?.file_token;
 if(!file||evidence.some(a=>a.file_token!==file)||(selectedToken&&selectedToken!==file))return;
 const key='attached-slip:ocr:'+file;
 let draft=await storage.get(key);
 if(!draft){
  const source=(row.members||[row.source]).find(x=>x.r.fields['หลักฐานการโอน']?.some(a=>a.file_token===file));
  const {bytes}=await downloadBitableAttachment(owner,{table:SUMMARY,record:source.r.record_id,field:'หลักฐานการโอน',token:file});
  if(!bytes.length||bytes.length>6*1024*1024)return;
  const mime=bytes[0]===137?'image/png':bytes[0]===255?'image/jpeg':String.fromCharCode(...bytes.slice(8,12))==='WEBP'?'image/webp':null;
  if(!mime)return;
  let bin='';
  for(let i=0;i<bytes.length;i+=32768)bin+=String.fromCharCode(...bytes.subarray(i,i+32768));
  const image=btoa(bin),ocr=await matchOCR(owner.env,image,mime),ref=String(ocr.ref||'').replace(/\s/g,'');
  const hash=await digest(image);
  draft={id:crypto.randomUUID(),tableAttachment:true,file,hash,ocr,ref,refKey:ref?'paidRef:'+await digest(ref):'unconfirmed:'+hash};
  await storage.put(key,draft);
 }
 const automatic=draft.ref&&payerCompany(draft.ocr)===row.company_id&&slipFits(draft.ocr,row);
 if(!automatic&&!selectedToken)return;
 // A single table row cannot assert a manual match for an entire grouped payment.
 if(!automatic&&row.members)return;
 await storage.put('draft:'+draft.id,{...draft,owner:recipient,at:Date.now()});
 const result=await portalAction(owner,{op:'commit',pairs:[{draft:draft.id,id:row.id,company:row.company_id,attached:true,manual:automatic?undefined:manualTarget(row)}]},{stage:'transfer',recipient});
 return result.results[0]?.ok;
}
async function commitUrgent(owner,row,draft,manual){
 const records=row.members.map(({r})=>{
  const evidence=r.fields['หลักฐานการโอน']||[];
  if(evidence.some(a=>a.file_token!==draft.file))throw Error('พบสลิปอื่นในชุดเบิก กรุณาตรวจหลักฐาน');
  return {record_id:r.record_id,fields:{'หลักฐานการโอน':[{file_token:draft.file}],'เวลาที่แมต':Date.now(),'รายการสำเร็จ':true}};
 });
 const reservation={manual,id:row.id,at:Date.now(),file:draft.file,records:records.map(r=>r.record_id)};
 await owner.ctx.storage.put(draft.refKey,reservation);
 await api(owner.env,recordsPath(SUMMARY)+'/batch_update','POST',{records});
 await owner.ctx.storage.put('paidHash:'+draft.hash,reservation);
}
export async function portalAction(owner,b,session){
 const {ctx,env}=owner, saved=session||await portalAuth(owner,b.token),test=saved.stage==='test';
 if(b.op==='rows')return {ok:true,test,rows:(await queue(owner,test)).map(view)};
 if(test)throw Error('TEST ดูและคัดลอกตัวอย่างได้ แต่ไม่รับสลิปจริงและไม่เปลี่ยนสถานะจ่าย');
 if(b.op==='resume')return {ok:true,drafts:await resumeDrafts(owner,saved)};
 if(b.op==='reread')return rereadDraft(owner,b.draft,saved,b.force===true);
 if(b.op==='discard'){
  const d=await ctx.storage.get('draft:'+b.draft)||await ctx.storage.get('external:draft:'+b.draft);
  if(!d)return {ok:true};
  if(d.owner!==saved.recipient)throw Error('ไม่มีสิทธิ์');
  if(await ctx.storage.get('paidHash:'+d.hash)||await ctx.storage.get(d.refKey))throw Error('สลิปอยู่ระหว่างยืนยันหรือบันทึกแล้ว');
  const keys=['draft:'+d.id,'external:draft:'+d.id];
  if((await ctx.storage.get('draftHash:'+d.hash))?.id===d.id)keys.push('draftHash:'+d.hash);
  await ctx.storage.delete(keys);
  return {ok:true};
 }
 if(b.op==='reference')return reviewDraftReference(owner,b.draft,b.ref,saved,b.accountMask);
 if(b.op==='prepare'){
  if(!['image/jpeg','image/png','image/webp'].includes(b.mime)||typeof b.image!=='string'||b.image.length>9*1024*1024)throw Error('รับ JPG/PNG/WebP ไม่เกิน 6 MB ต่อใบ');
  const bin=atob(b.image),bytes=Uint8Array.from(bin,c=>c.charCodeAt(0)),hash=await digest(b.image);
  if(await ctx.storage.get('paidHash:'+hash))throw Error('สลิปนี้เคยแนบแล้ว');
  let draft=await ctx.storage.get('draftHash:'+hash);
  if(draft&&draft.owner===saved.recipient&&Date.now()-draft.at<2*3600000){
   if(draft.ocrVersion!==3)await upgradeDraft(owner,draft,b.image,b.mime);
   return {ok:true,draft};
  }
  const o=await matchOCR(env,b.image,b.mime);
  const ref=String(o.ref||'').replace(/\s/g,'');

  const refKey=ref?'paidRef:'+await digest(ref):'unconfirmed:'+hash;
  if(await ctx.storage.get(refKey))throw Error('เลขอ้างอิงนี้เคยใช้แล้ว');
  const file=await uploadBytesToBitable(env,bytes.buffer,b.filename||'transfer.jpg');
  draft={id:crypto.randomUUID(),hash,refKey,ref,ocr:o,ocrVersion:3,file,filename:b.filename||'transfer.jpg',mime:b.mime,owner:saved.recipient,at:Date.now()};
  await retainDraftImage(owner,draft,b.image,b.mime);await saveDraft(owner,draft);
  return {ok:true,draft};
 }
 if(b.op==='commit'){
  if(!Array.isArray(b.pairs)||b.pairs.length<1||b.pairs.length>50)throw Error('เลือก 1–50 รายการ');
  const results=[], used=new Set();
  for(const p of b.pairs){try{
   const d=await ctx.storage.get('draft:'+p.draft);
   if(!d||d.owner!==saved.recipient||Date.now()-d.at>2*3600000)throw Error('สลิปหมดอายุ กรุณาอ่านใหม่');
   if(!d.ref&&!Array.isArray(p.manual))throw Error('กรอกเลขที่รายการจากธนาคารก่อนยืนยัน');
   const done=await ctx.storage.get('paidHash:'+d.hash);
   if(done){if(done.id===p.id){results.push({id:p.id,ok:true,already:true});continue;}throw Error('สลิปถูกใช้กับรายการอื่นแล้ว');}
   if(used.has(p.id))throw Error('เลือกใบสรุปซ้ำในชุดนี้');used.add(p.id);
   const prior=await ctx.storage.get(d.refKey);if(prior&&prior.id!==p.id)throw Error('เลขอ้างอิงสลิปถูกใช้แล้ว');
   if(prior?.records&&prior.file===d.file){
    const all=await snapshot(env),written=new Set(all.filter(x=>x.r.fields['รายการสำเร็จ']===true&&x.r.fields['หลักฐานการโอน']?.some(a=>a.file_token===d.file)).map(x=>x.r.record_id));
    if(prior.records.every(id=>written.has(id))){await ctx.storage.put('paidHash:'+d.hash,prior);results.push({id:p.id,ok:true,already:true});continue;}
   }
   const payable=(await groupedInternalTransfers(owner)).find(row=>row.id===p.id);
   if(payable?.members){
    if(p.attached&&!payable.members.some(x=>x.r.fields['หลักฐานการโอน']?.some(a=>a.file_token===d.file)))throw Error('หลักฐานเปลี่ยนแล้ว');
    if(payable.company_id!==p.company||!(p.manual?confirmsTarget(p,payable):slipFits(d.ocr,payable)))throw Error('สลิปไม่ตรงกับยอดรวม บริษัท หรือผู้รับ');
    await commitUrgent(owner,payable,d,p.manual?{by:saved.recipient,target:p.manual}:null);results.push({id:p.id,ok:true});continue;
   }
   const x=payable?.source;if(!x)throw Error('รายการไม่อยู่ในคิวรอโอนหรือเป็น TEST');
   if(x.j.company.id!==p.company)throw Error('บริษัทไม่ตรง');
   if(!(p.manual?confirmsTarget(p,view(x)):slipFits(d.ocr,view(x))))throw Error('ยอด สกุลเงิน หรือบัญชีผู้รับไม่ตรง');
   const fp=await fingerprint(x.r,x.j);
   x.r=(await api(env,recordsPath(SUMMARY)+'/'+p.id)).record;
   if((financeStage(x.r,x.j)!=='transfer'&&!await payableBeforeSigning(owner,x.r,x.j))||await fingerprint(x.r,x.j)!==fp)throw Error('ข้อมูลเปลี่ยน กรุณาโหลดใหม่');
   const old=x.r.fields['หลักฐานการโอน']||[];
   if((p.attached&&(!old.length||old.length!==1))||old.some(f=>f.file_token!==d.file))throw Error('มีหลักฐานอยู่แล้ว ต้องตรวจใน Lark ก่อนเพื่อไม่แนบทับ');
   const reserve={manual:p.manual?{by:saved.recipient,target:p.manual}:null,id:p.id,at:Date.now(),file:d.file};await ctx.storage.put(d.refKey,reserve);
   // Attach before setting paid. Retry can recover after either write without replacing another slip.
   await api(env,recordsPath(SUMMARY)+'/'+p.id,'PUT',{fields:{'หลักฐานการโอน':[{file_token:d.file}],'เวลาที่แมต':Date.now()}});
   await api(env,recordsPath(SUMMARY)+'/'+p.id,'PUT',{fields:{'รายการสำเร็จ':true}});
   await ctx.storage.put('paidHash:'+d.hash,reserve);results.push({id:p.id,ok:true});
  }catch(e){results.push({id:p.id,ok:false,error:e.message});}}
  console.log('TRANSFER_ATTACH_RESULTS',JSON.stringify(results));return {ok:true,results};
 }
 throw Error('คำสั่งไม่ถูกต้อง');
}
export function transferPage(token){return `<!doctype html><html lang="th"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer"><title>รายการโอน • ผู้ช่วยบัญชี</title><style>
*{box-sizing:border-box}body{margin:0;background:#f3f5fa;color:#17213b;font:16px system-ui,sans-serif}main{max-width:1050px;margin:auto;padding:24px 16px 80px}h1{font-size:28px}h2{font-size:20px}.box,article{background:white;border:1px solid #dce2ec;border-radius:16px;padding:18px;margin:12px 0}.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:12px}article{margin:0}button,select{padding:12px;border:1px solid #bcc8dd;border-radius:10px;font:inherit;cursor:pointer;background:white;color:#17213b}button.primary{background:#293cbd;color:white;border:0}button:disabled{opacity:.45;cursor:default}.muted{color:#637087;font-size:14px}.amount{font-size:26px;font-weight:700;margin:12px 0}.actions{display:flex;gap:8px;flex-wrap:wrap}.warn{background:#fff1d8;padding:14px;border-radius:10px}a{color:#293cbd}.slip{display:grid;grid-template-columns:70px 1fr;gap:12px;margin:14px 0;padding:12px;border:1px solid #dde3ed;border-radius:12px}.slip img{width:70px;height:90px;object-fit:contain}.slip select{width:100%;margin:6px 0}.ok{color:#087c49}.bad{color:#b22b31}input[type=file]{max-width:100%}#notice{white-space:pre-line}#drop{border:2px dashed #aab8d4;padding:20px;border-radius:12px;margin:12px 0}
.slip>div{min-width:0;overflow-wrap:anywhere}.slip input{max-width:100%;padding:10px;margin:4px 4px 4px 0;border:1px solid #bcc8dd;border-radius:8px;font:inherit}.slip .review{display:block;text-align:left;margin:8px 0;color:#1546a6;border-color:#7197ea;background:#f2f6ff;max-width:100%}.slip button{white-space:normal}#readyInfo{color:#314970}@media(max-width:550px){.slip{grid-template-columns:1fr}.slip input{width:100%}}
.requested{display:flex;align-items:center;gap:5px 9px;flex-wrap:wrap;margin:10px 0 6px;font-size:14px;font-weight:600;color:#334155;font-variant-numeric:tabular-nums}.requested b{border-radius:12px;background:#eef2ff;color:#39499a;font-size:12px;padding:3px 8px}.requested.fresh b{background:#dcfce7;color:#166534}.requested.unknown{color:#92400e}#requestOrder{width:auto;max-width:100%;margin:0}
</style><main><div class="muted">ผู้ช่วยบัญชี • นอต</div><h1>รายการรอโอนทั้งหมด</h1><div id="summary" class="box"></div><div id="notice" class="warn">กำลังโหลด…</div><div class="actions"><button id="refresh">โหลดรายการล่าสุด</button><button id="uploadJump">ไปแนบสลิป</button><select id="requestOrder" aria-label="เรียงตามเวลาตั้งเบิก (เวลาไทย)"><option value="new">ตั้งเบิกใหม่สุดก่อน</option><option value="old">ตั้งเบิกเก่าสุดก่อน</option></select></div><div id="queue"></div><section class="box" id="upload"><h2>โอนแล้ว → แนบสลิปหลายใบ</h2><p>เลือกสลิปได้พร้อมกัน 20 ใบหรือสูงสุด 50 ใบ ระบบอ่านและเสนอคู่ให้ตรวจ ก่อนยืนยันแนบทั้งหมดครั้งเดียว เมื่อแนบสำเร็จ ระบบติ๊ก “รายการสำเร็จ” ให้อัตโนมัติ</p><div id="drop"><input id="files" type="file" accept="image/jpeg,image/png,image/webp" multiple><p class="muted">หรือลากรูปสลิปมาวางที่นี่</p></div><div id="paste" role="textbox" aria-label="วางภาพสลิปที่คัดลอก" contenteditable="true" tabindex="0" class="warn">คลิกที่นี่แล้ววางภาพสลิปที่คัดลอก</div><div id="progress"></div><div id="slips"></div><p id="readyInfo" role="status"></p><label style="display:flex;gap:10px;align-items:flex-start;margin:18px 0"><input type="checkbox" id="confirmPaid" style="width:auto;margin-top:5px">โอนเงินจริงแล้ว และตรวจบริษัท ผู้รับเงิน ยอด บัญชี และรายการที่เลือกกับสลิปแล้ว</label><button class="primary" id="commit" disabled>ยืนยันแนบทั้งหมด</button><p id="result"></p></section></main><script>
const TOKEN=${JSON.stringify(token)},$=id=>document.getElementById(id);let rows=[],slips=[],test=false,busy=false,reading=false,readyKey="";const fmt=n=>Number(n).toLocaleString('th-TH',{minimumFractionDigits:2,maximumFractionDigits:2});
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));const dg=v=>String(v||'').replace(/\\D/g,'');
async function api(op,p={}){const r=await fetch('/?act=transfer-api',{method:'POST',signal:AbortSignal.timeout(['rows','resume'].includes(op)?45000:180000),headers:{'Content-Type':'application/json'},body:JSON.stringify({token:TOKEN,op,...p})});const j=await r.json();if(!j.ok)throw Error(j.error||'ไม่สำเร็จ');return j;}
async function copy(v,b){try{await navigator.clipboard.writeText(v);b.textContent='คัดลอกแล้ว ✓';setTimeout(()=>b.textContent=b.dataset.label,1600);}catch{prompt('คัดลอกข้อมูลนี้',v);}}
function totalText(items){return [...new Set(items.map(r=>r.currency))].map(currency=>fmt(items.filter(r=>r.currency===currency).reduce((s,r)=>s+Math.round(r.amount*100),0)/100)+' '+currency).join(' + ')||'0.00 THB';}
const requestClock=new Intl.DateTimeFormat('th-TH-u-ca-buddhist-nu-latn',{timeZone:'Asia/Bangkok',day:'numeric',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
function requestStamp(r){
 const t=Number(r.requestedAt);
 if(!Number.isFinite(t)||t<1e12||t>8640000000000000)return 0;
 return t;
}
function requestTag(r,today){
 const t=requestStamp(r);
 if(!t)return '<div class="requested unknown">ไม่พบเวลาตั้งเบิก</div>';
 const age=today-Math.floor((t+25200000)/86400000);
 const when=age===0?'วันนี้':age===1?'เมื่อวาน':age>1?age+' วันก่อน':'';
 return '<div class="requested'+(age===0?' fresh':'')+'"><span>'+(r.multiRequest?'ตั้งเบิกล่าสุด':'ตั้งเบิก')+' '+esc(requestClock.format(t))+' น.</span>'+(when?'<b>'+when+'</b>':'')+'</div>';
}
$('requestOrder').onchange=()=>renderQueue();
function renderQueue(){const today=Math.floor((Date.now()+25200000)/86400000),direction=$('requestOrder').value==='old'?1:-1;const root=$('queue');root.innerHTML='';$('summary').innerHTML='<strong>รอโอนทั้งหมด '+rows.length+' รายการ</strong><div class="amount">'+esc(totalText(rows))+'</div><div class="muted">เบิกภายใน '+rows.filter(r=>!r.kind||r.kind==='internal').length+' รายการ • คู่ค้า '+rows.filter(r=>r.kind==='partner').length+' รายการ • DEALPAY '+rows.filter(r=>r.kind==='dealpay').length+' รายการ</div>';for(const cid of [...new Set(rows.map(r=>r.company_id))]){const group=rows.filter(r=>r.company_id===cid).sort((a,b)=>{const x=requestStamp(a),y=requestStamp(b);return x&&y?direction*(x-y):Number(!x)-Number(!y)}),s=document.createElement('section');s.innerHTML='<h2>'+esc(group[0].company)+'</h2><p>'+group.length+' รายการโอน • '+group.reduce((n,r)=>n+r.bills,0)+' บิล • รวม '+esc(totalText(group))+'</p><div class="grid"></div>';for(const r of group){const a=document.createElement('article');a.innerHTML='<strong>'+esc(r.name)+'</strong><div>'+esc(r.bank)+' · '+esc(r.paymentInstructions||r.account)+'</div><div class="amount">'+fmt(r.amount)+' '+esc(r.currency)+'</div>'+requestTag(r,today)+'<div class="muted">'+esc(r.doc)+' • '+r.bills+' บิล</div><p class="expense-summary">รายการ: '+esc(r.summary)+'</p>'+(r.hasSlip?'<p class="warn">มีสลิปอยู่แล้ว ตรวจรายการก่อนโอนซ้ำ</p>':'')+'<p class="actions"><button data-label="คัดลอกบัญชี">คัดลอกบัญชี</button><button data-label="คัดลอกยอด">คัดลอกยอด</button><button data-label="คัดลอกรายการ">คัดลอกรายการ</button></p><a target="_blank" rel="noopener noreferrer" href="'+esc(r.pdf)+'">'+(r.pendingSignedPdf?'ดูใบเบิกพร้อมไฟล์แนบ (รอ PDF ลงนาม)':'ดู PDF รวมไฟล์แนบ')+'</a>'+(r.originalPdf?' • <a target="_blank" rel="noopener noreferrer" href="'+esc(r.originalPdf)+'">PDF ต้นฉบับ</a>':'');const b=a.querySelectorAll('button');b[0].hidden=!!r.paymentInstructions;b[0].onclick=()=>copy(dg(r.account),b[0]);b[1].onclick=()=>copy(r.amount.toFixed(2),b[1]);b[2].onclick=()=>copy(r.summary,b[2]);s.querySelector('.grid').append(a);}root.append(s);}if(!rows.length)root.textContent='ไม่มีรายการรอโอน';}
async function load(){try{const j=await api('rows');rows=j.rows;test=j.test;$('notice').textContent=test?'TEST • ห้ามโอนเงินจริง • หน้านี้ดูและคัดลอกเพื่อทดสอบเท่านั้น ไม่บันทึกจ่าย':'เลือกบริษัทให้ตรงกับบัญชีที่ใช้โอน แล้วคัดลอกบัญชีและยอดไปโอนผ่านธนาคาร';$('files').disabled=test||reading;renderQueue();renderSlips();}catch(e){$('notice').textContent=e.message;}}
${accountFits.toString()}
${bankCode.toString()}
${payerCompany.toString()}
${sameBiller.toString()}
${slipFits.toString()}
${manualTarget.toString()}
${slipChoices.toString()}
${reviewSuggestions.toString()}
function readySlips(){
 return slips.filter(s=>s.draft&&!s.pending&&!s.dirty&&(s.manualMode?s.manual:s.draft.ref)&&s.id&&s.company&&!s.done&&!s.error);
}
function renderSlips(){
 const root=$('slips');root.innerHTML='';
 for(const s of slips){
  const el=document.createElement('div');el.className='slip';
  el.innerHTML=(s.url?'<img src="'+esc(s.url)+'">':'<div></div>')+'<div><strong>'+esc(s.name)+'</strong><p>'+esc(s.error||(s.done?'แนบสำเร็จ • รายการสำเร็จแล้ว':s.draft?fmt(s.draft.ocr.amount)+' '+s.draft.ocr.currency+' · '+s.draft.ocr.recipient_name+(s.draft.ocr.recipient_acct_mask||s.draft.ocr.recipient_acct?' · '+(s.draft.ocr.recipient_acct_mask||s.draft.ocr.recipient_acct):''):'รออ่านสลิป'))+'</p></div>';
  const box=el.lastChild;
  if(s.draft&&!s.error){const detail=document.createElement('p');detail.className='muted';detail.textContent='ธนาคารผู้รับ: '+(s.draft.ocr.recipient_bank||'อ่านไม่ได้')+' • เลขที่รายการ: '+(s.draft.ref||(s.manualMode?'เลือกเองได้โดยไม่ต้องกรอกเลขที่รายการ':'อ่านเลขที่รายการไม่ได้ • เลือกรายการเองได้'));box.append(detail);}
  if(s.draft&&!s.done&&!s.pending){
   if(s.commitError){const failure=document.createElement('p');failure.className='warn';failure.textContent='แนบไม่สำเร็จ • '+s.commitError;box.append(failure);}
   const refInput=document.createElement('input');refInput.setAttribute('aria-label','เลขที่รายการตามสลิป');refInput.placeholder='เลขที่รายการ (ถ้ามี)';refInput.value=s.editRef??(s.draft.ref||'');refInput.disabled=busy||s.manualMode;box.append(refInput);
   const accountInput=document.createElement('input');accountInput.setAttribute('aria-label','เลขบัญชีผู้รับตามสลิป');accountInput.placeholder='เลขบัญชีผู้รับตามสลิป';accountInput.value=s.editMask??(s.draft.ocr.recipient_acct_mask||s.draft.ocr.recipient_acct||'');accountInput.disabled=busy||s.manualMode;box.append(accountInput);
   refInput.oninput=accountInput.oninput=()=>{
    s.editRef=refInput.value;s.editMask=accountInput.value;
    s.dirty=s.editRef!==(s.draft.ref||'')||s.editMask!==(s.draft.ocr.recipient_acct_mask||s.draft.ocr.recipient_acct||'');
    $('confirmPaid').checked=false;updateCommit();
   };
   const refSave=document.createElement('button');refSave.textContent='บันทึกเลขที่รายการและบัญชีที่ตรวจแล้ว';refSave.disabled=busy||s.manualMode;refSave.onclick=async()=>{const value=refInput.value;$('confirmPaid').checked=false;busy=true;renderSlips();try{const j=await api('reference',{draft:s.draft.id,ref:value,accountMask:accountInput.value});s.draft=j.draft;delete s.editRef;delete s.editMask;s.dirty=false;s.error='';s.id='';}catch(e){s.error=e.message;}busy=false;renderSlips();};box.append(refSave);
   const o=s.draft.ocr,detected=payerCompany(o),all=slipChoices(o,rows,'');
   if(!s.company&&!s.manualCompany)s.company=detected||(all.length===1?all[0].company_id:'');
   const cs=document.createElement('select');cs.setAttribute('aria-label','บริษัทผู้จ่าย');
   cs.innerHTML='<option value="">เลือกบริษัทผู้จ่าย</option>'+[...new Set([...rows.map(r=>r.company_id),...(detected?[detected]:[])])].map(id=>'<option value="'+esc(id)+'">'+esc(rows.find(r=>r.company_id===id)?.company||o.sender_name)+'</option>').join('');
   cs.value=s.company||'';cs.disabled=busy||!!detected&&!s.manualMode;
   cs.onchange=()=>{$('confirmPaid').checked=false;s.company=cs.value;s.manualCompany=true;s.id='';renderSlips();};box.append(cs);
   const toggle=document.createElement('button');toggle.textContent=s.manualMode?'กลับไปจับคู่อัตโนมัติ':'เลือกรายการเอง';toggle.disabled=busy;
   toggle.onclick=()=>{if(s.dirty&&!confirm('ทิ้งข้อมูลที่ยังไม่ได้บันทึกแล้วเปลี่ยนโหมด?'))return;delete s.editRef;delete s.editMask;s.dirty=false;s.manualMode=!s.manualMode;s.commitError='';s.id='';s.manual=null;s.error='';if(!s.manualMode){s.company=detected||'';s.manualCompany=false;}$('confirmPaid').checked=false;renderSlips();};box.append(toggle);
   const choices=s.manualMode?rows.filter(r=>s.company&&r.company_id===s.company&&!r.hasSlip).sort((a,b)=>Number(b.amount===Number(o.amount))-Number(a.amount===Number(o.amount))):s.company?slipChoices(o,rows,s.company):[];
   const current=choices.find(r=>r.id===s.id);
   if(!current||(s.manualMode&&JSON.stringify(s.manual)!==JSON.stringify(manualTarget(current)))){s.id='';s.manual=null;}
   if(!s.manualMode&&!s.id&&choices.length===1&&!choices[0].paymentInstructions&&!s.error)s.id=choices[0].id;
   const rs=document.createElement('select');rs.setAttribute('aria-label','รายการที่โอน');
   rs.innerHTML='<option value="">'+(!s.company?'เลือกบริษัทผู้จ่ายก่อน':s.manualMode?'เลือกรายการที่โอนไปแล้ว':choices.length>1?'พบหลายรายการ กรุณาเลือก':choices.length?'เลือกรายการที่โอน':'ไม่พบรายการรอโอนที่ตรงกับสลิป')+'</option>'+choices.map(r=>'<option value="'+esc(r.id)+'">'+esc(r.doc+' · '+r.name+' · '+fmt(r.amount)+' '+r.currency+(s.manualMode?' · '+r.bank+' '+r.account:''))+'</option>').join('');
   rs.value=s.id||'';rs.disabled=busy;rs.onchange=()=>{$('confirmPaid').checked=false;s.commitError='';s.id=rs.value;const picked=choices.find(r=>r.id===s.id);s.manual=s.manualMode&&picked?manualTarget(picked):null;renderSlips();};box.append(rs);
   const info=document.createElement('p');info.className=s.id?'ok':'muted';
   info.textContent=s.id?'จับคู่แล้ว • ตรวจชื่อ บริษัท ยอด และบัญชีก่อนยืนยัน':detected?'อ่านบริษัทผู้จ่ายได้จากสลิป':'ยังระบุบริษัทผู้จ่ายไม่ได้';
   if(!choices.length&&s.company){
    const near=reviewSuggestions(o,rows,s.company);
    info.style.whiteSpace='pre-line';
    info.textContent=near.length?['พบรายการบริษัทและยอดตรงกัน '+near.length+' รายการ',...near,'สลิปอ่านได้ '+(o.recipient_acct_mask||o.recipient_acct||'ไม่เห็นเลขบัญชี')+' · '+(o.recipient_bank||'ไม่เห็นชื่อธนาคาร'),'เทียบกับภาพสลิปต้นฉบับ หากระบบอ่านผิด ให้แก้ช่องบัญชีผู้รับด้านบนแล้วกดบันทึก'].join('\\n'):'ยังไม่มีรายการรอโอนสกุลเงินและยอดนี้ในคิวของบริษัทที่เลือก';

   }
   if(s.company&&!rows.some(r=>r.company_id===s.company))info.textContent='บริษัทนี้ยังไม่มีรายการในคิวรอโอน ตรวจสถานะอนุมัติใน Lark';
   if(choices.some(r=>r.paymentInstructions))info.textContent='จ่ายตาม PDF • เทียบรหัสควบคุมหรือเลขอ้างอิงใน Pay-In กับสลิป แล้วเลือกรายการ';
   if(!s.manualMode&&s.id&&!s.draft.ref){
    info.className='warn';info.textContent='พบคู่ที่ตรง แต่ไม่มีเลขที่รายการ กรอกเลขจากสลิป หรือกดเลือกใบนี้เองหลังตรวจภาพ';
   }
   if(s.manualMode)info.textContent=s.id?'เลือกใบเบิกแล้ว • ตรวจภาพสลิปแล้วติ๊กยืนยันด้านล่างได้เลย':'ตรวจชื่อผู้รับ บัญชี และยอดจากภาพต้นฉบับ แล้วเลือกรายการที่โอนจริง';
   box.append(info);
   if(!s.manualMode&&s.company&&!s.error&&(!choices.length||s.id&&!s.draft.ref)){
    const matches=rows.filter(r=>!r.hasSlip&&r.company_id===s.company&&Number(o.amount)>0&&
     r.currency===String(o.currency||'').toUpperCase()&&Math.round(Number(o.amount)*100)===Math.round(r.amount*100)&&(!choices.length||r.id===s.id));
    for(const r of matches){
     const choose=document.createElement('button');choose.className='review';choose.disabled=busy||test;
     const label=r.doc+' · '+r.name+' · '+fmt(r.amount)+' '+r.currency+' · '+r.bank+' '+(r.account||r.paymentInstructions||'');
     const conflict=!slipFits(o,r);
     choose.textContent=(conflict?'ยอดตรง แต่ข้อมูลผู้รับต้องตรวจเพิ่ม • ':'')+'ตรวจแล้ว เลือกใบนี้เอง • '+label;
     choose.onclick=()=>{
      if(s.dirty){alert('บันทึกข้อมูลที่แก้ไขก่อนเลือกรายการ');return;}
      if(conflict&&!confirm('ระบบจับคู่อัตโนมัติไม่ได้ กรุณาตรวจภาพสลิปต้นฉบับกับ '+label+' หากบัญชีจริงไม่ตรง ให้ยกเลิก ยืนยันว่าเป็นรายการนี้หรือไม่?'))return;
      s.manualMode=true;s.id=r.id;s.manual=manualTarget(r);s.commitError='';$('confirmPaid').checked=false;renderSlips();
     };box.append(choose);
    }
   }
   if(s.url){
    const preview=document.createElement('a');preview.href=s.url;preview.target='_blank';preview.rel='noopener';preview.textContent='ดูภาพสลิปขนาดเต็ม';
    preview.onclick=e=>{e.preventDefault();const dialog=document.createElement('dialog'),img=document.createElement('img'),close=document.createElement('button');img.src=s.url;img.style.cssText='width:100%;height:auto;max-width:none';close.textContent='ปิดภาพ';close.onclick=()=>dialog.close();dialog.append(close,img);dialog.onclose=()=>dialog.remove();document.body.append(dialog);dialog.showModal();};box.append(preview);
   }
   if(s.error||!choices.length||!s.draft.ref){const retry=document.createElement('button');retry.textContent='อ่านสลิปนี้ใหม่';retry.disabled=busy;retry.onclick=async()=>{busy=true;renderSlips();try{const j=await api('reread',{draft:s.draft.id,force:true});s.draft=j.draft;s.url=j.preview;s.error='';s.manualMode=false;s.manual=null;s.id='';s.dirty=false;delete s.editMask;delete s.editRef;$('confirmPaid').checked=false;}catch(e){s.error=e.message;}busy=false;renderSlips();};box.append(retry);}
  }
  if(!s.done){
   const remove=document.createElement('button');remove.textContent='ลบสลิปนี้';remove.disabled=busy||!!s.pending;
   remove.onclick=async()=>{if(busy)return;busy=true;$('confirmPaid').checked=false;renderSlips();
    try{if(s.draft)await api('discard',{draft:s.draft.id});slips=slips.filter(item=>item!==s);}
    catch(e){$('progress').textContent=e.message;}
    finally{busy=false;renderSlips();}
   };box.append(remove);
  }
  root.append(el);
 }
 updateCommit();
}
async function resume(){
 if(test||busy||reading)return;reading=true;$('files').disabled=true;
 try{const j=await api('resume');let i=0;for(const d of j.drafts){
  if(slips.some(s=>s.draft?.id===d.id))continue;
  const s={draft:d,pending:true,name:d.filename||'สลิป '+d.ref};slips.push(s);$('progress').textContent='กู้คืนและอ่านสลิปเดิม '+(++i)+' / '+j.drafts.length+' ใบ…';
  try{const r=await api('reread',{draft:d.id});s.draft=r.draft;s.url=r.preview;}catch(e){s.error=e.message;}
  s.pending=false;renderSlips();
 }$('progress').textContent='กู้คืนสลิป '+j.drafts.length+' ใบ • ตรวจคู่รายการแล้วกดยืนยันแนบทั้งหมด';
 }catch(e){$('progress').textContent='กู้คืนสลิปไม่สำเร็จ: '+e.message;}
 reading=false;$('files').disabled=false;renderSlips();
}
function updateCommit(){
 const ready=readySlips(),key=JSON.stringify(ready.map(s=>[s.id,s.company,s.draft.id,s.manual]));
 if(readyKey!==key){$('confirmPaid').checked=false;readyKey=key;}
 const remaining=slips.filter(s=>!s.done).length-ready.length;
 $('readyInfo').textContent=(reading?'กำลังอ่านใบอื่น • ':'')+'พร้อมแนบ '+ready.length+' ใบ • รอตรวจ '+remaining+' ใบ'+(slips.some(s=>s.dirty)?' • กดบันทึกข้อมูลที่แก้ไขก่อน':'')+(ready.length&&!$('confirmPaid').checked?' • ตรวจรายการแล้วติ๊กยืนยันด้านล่าง':'');
 const summary=$('readyInfo');summary.style.whiteSpace='pre-line';
 slips.forEach((s,i)=>{
  if(s.done||ready.includes(s)||s.pending)return;
  const o=s.draft?.ocr;
  const why=s.error?'อ่านไม่ได้ ลองอ่านใหม่':s.dirty?'บันทึกข้อมูลที่แก้ไข':!s.company?'เลือกบริษัท':s.manualMode?'เลือกรายการเอง':s.id&&!s.draft.ref?'ไม่มีเลขธุรกรรม ตรวจภาพแล้วกด “ตรวจแล้ว เลือกใบนี้เอง”':'ตรวจบัญชีและเลือกรายการให้ตรงกับภาพ';
  summary.textContent+='\\nใบที่ '+(i+1)+(o?.amount?' • '+fmt(o.amount)+' '+(o.currency||''):'')+' • '+why;
 });
 $('commit').disabled=busy||test||!ready.length||!$('confirmPaid').checked;
 $('commit').textContent='ยืนยันแนบเฉพาะใบที่พร้อม ('+ready.length+' รายการ)';
}
async function imageData(file,preserve=false){if(['image/jpeg','image/png','image/webp'].includes(file.type)&&file.size<=6*1024*1024)return new Promise((resolve,reject)=>{const r=new FileReader();r.onload=()=>resolve(r.result);r.onerror=()=>reject(Error('อ่านไฟล์ไม่สำเร็จ'));r.readAsDataURL(file);});if(file.size>20*1024*1024)throw Error('ไฟล์ใหญ่เกิน 20 MB');const url=URL.createObjectURL(file),im=new Image();im.src=url;await im.decode();const scale=Math.min(1,1800/Math.max(im.width,im.height)),c=document.createElement('canvas');c.width=Math.round(im.width*scale);c.height=Math.round(im.height*scale);c.getContext('2d').drawImage(im,0,0,c.width,c.height);const data=c.toDataURL('image/jpeg',.9);URL.revokeObjectURL(url);return data;}
async function add(files,preserve=false){if(test||busy||reading)return;$('confirmPaid').checked=false;if(slips.length+files.length>50){alert('อัปโหลดได้สูงสุด 50 ใบต่อชุด');return;}reading=true;$('files').disabled=true;updateCommit();for(const f of files){const s={name:f.name,pending:true};slips.push(s);try{s.url=await imageData(f,preserve);renderSlips();$('progress').textContent='อ่านสลิป '+slips.length+' ใบ…';const j=await api('prepare',{image:s.url.split(',')[1],mime:s.url.slice(5,s.url.indexOf(';')),filename:f.name});const existing=slips.find(x=>x!==s&&x.draft&&(x.draft.id===j.draft.id||x.draft.hash===j.draft.hash||j.draft.ref&&x.draft.ref===j.draft.ref));if(existing){if(existing.done)throw Error('สลิปนี้แนบสำเร็จแล้ว');$('progress').textContent='ข้ามสลิปซ้ำ';slips.splice(slips.indexOf(s),1);}else s.draft=j.draft;}catch(e){s.error=e.message;}s.pending=false;renderSlips();}reading=false;$('files').disabled=false;$('progress').textContent='อ่านเสร็จ ตรวจบริษัทผู้จ่ายและคู่รายการก่อนยืนยัน';renderSlips();}
$('paste').onpaste=e=>{e.preventDefault();if(test||busy)return;let files=[...e.clipboardData.files].filter(f=>/^image\\/(jpeg|png|webp)$/.test(f.type));if(!files.length){const doc=new DOMParser().parseFromString(e.clipboardData.getData('text/html')||e.clipboardData.getData('text/plain'),'text/html');for(const im of doc.querySelectorAll('img')){const m=im.getAttribute('src')?.match(/^data:(image\\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/);if(!m||m[2].length>8*1024*1024)continue;try{files.push(new File([Uint8Array.from(atob(m[2]),c=>c.charCodeAt(0))],im.getAttribute('alt')||'pasted-slip.jpg',{type:m[1]}));}catch{}}}if(files.length)add(files,true);else $('progress').textContent='ไม่พบภาพในคลิปบอร์ด กรุณาคัดลอกภาพสลิปหรือเลือกไฟล์';};
$('files').onchange=e=>add([...e.target.files]);$('drop').ondragover=e=>e.preventDefault();$('drop').ondrop=e=>{e.preventDefault();add([...e.dataTransfer.files]);};$('refresh').onclick=async()=>{if(!busy&&!reading){await load();if(!slips.length)await resume();}};$('uploadJump').onclick=()=>$('upload').scrollIntoView({behavior:'smooth'});
$('confirmPaid').onchange=()=>updateCommit();
$('commit').onclick=async()=>{if(busy||test||!$('confirmPaid').checked)return;const selected=readySlips();if(!selected.length)return;if(new Set(selected.map(s=>s.id)).size!==selected.length){alert('มีหลายสลิปเลือกใบสรุปเดียวกัน กรุณาตรวจใหม่');return;}$('confirmPaid').checked=false;busy=true;renderSlips();let ok=0,fail=0;for(const s of selected){try{const pair={draft:s.draft.id,id:s.id,company:s.company,manual:s.manualMode?s.manual:null};const j=await api('commit',{pairs:[pair]}),r=j.results[0];if(!r.ok)throw Error(r.error);s.done=true;s.commitError='';ok++;}catch(e){s.commitError=e.message;fail++;}$('result').textContent='แนบสำเร็จ '+ok+' รายการ • ไม่สำเร็จ '+fail+' รายการ';}await load();busy=false;renderSlips();};(async()=>{await load();await resume();})();
</script></html>`;}
