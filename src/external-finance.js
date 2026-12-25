import {ED,documentReady,documentCurrent,ensureExternalDocument,readExternalDocument} from './external-documents.js';
// Partner payments and per-customer refunds. This module never transfers money or creates PEAK documents.
import {api,recordsPath,people,textOf,digest,verifiedCallback,fingerprint,SUMMARY,snapshot,checkedStage,DELIVERY_AT} from './finance.js';
import {CFG} from './config.js';
import {companyFromName} from './companies.js';
import {matchOCR} from './match.js';
import {uploadBytesToBitable} from './lark.js';
import {transferPage,portalAuth,portalAction,groupedInternalTransfers,reconcileAttachedSlip,settleAttachedSlip,slipFits,confirmsTarget} from './transfer.js';
import {expenseSummary} from './expense-summary.js';
import {internalTransferDocument} from './internal-transfer-document.js';

export const EXTERNAL_FLOW_VERSION='finance-v6-approved-queue-table-slips';
export const EF={request:'บัญชีเช็กแล้ว → ส่งให้นอต',status:'สถานะงาน',not:'นอตตรวจผ่าน',may:'เมย์อนุมัติ',delivery:'หลักฐานส่งให้นอต',audit:'ข้อมูล Flow (ระบบ)'};
export const EXTERNAL_TABLES={
 partner:{table:'tbldczVhrFWfJ5ze',label:'คู่ค้า',doc:'รายการเบิก',company:'ชื่อบริษัท',name:'ชื่อบริษัทคู่ค้าผู้รับเงิน',amount:'ยอดโอนเงิน',account:'เลขบัญชีผู้รับเงิน',detail:'ชื่อรายการ',attachments:['เอกสารแนบ']},
 dealpay:{table:'tblQ1irGp6iyz0Mc',label:'DEALPAY คืนเงินลูกค้า',doc:'Case Number',company:'บริษัท',name:'ชื่อบัญชีผู้รับเงิน',amount:'จำนวนเงิน',account:'เลขที่บัญชีธนาคาร',detail:'ชื่อสถานที่ตั้งตู้',attachments:['สลิปโอนเงินที่ใช้บริการกับตู้','หลักฐานในระบบที่ลูกค้าจ่ายมา']}
};
const ePeakCompany={PSH:'NTQzNjI3',PWA:'MjUxNTQ2',ODP:'NDk1MTUw'};
const eDigits=v=>textOf(v).replace(/\D/g,'');
const eLink=v=>v&&typeof v==='object'?v.link||'':textOf(v);
const eMoney=v=>Number(v).toLocaleString('th-TH',{minimumFractionDigits:2,maximumFractionDigits:2});
const eMd=v=>textOf(v).replace(/[\\*_\[\]<>]/g,' ').replace(/\r?\n/g,' ');
const ePlain=content=>({tag:'plain_text',content});
const ePara=content=>({tag:'div',text:{tag:'lark_md',content}});
const eButton=(label,value,url)=>({tag:'button',text:ePlain(label),type:'default',...(url?{url}:{value})});
const eCard=(title,elements,color='blue')=>({config:{wide_screen_mode:true,update_multi:true,enable_forward:false},header:{template:color,title:ePlain(title)},elements});
const eAudit=r=>{try{const a=JSON.parse(textOf(r.fields[EF.audit]));return a?.version===1?a:null;}catch{return null;}};
const eClosed=r=>r.fields['รายการสำเร็จ']===true||r.fields['จ่ายแล้ว (PEAK)']===true;
const eUrl=x=>'https://ljpth1hipfdu.jp.larksuite.com/base/'+CFG.BASE_TOKEN+'?table='+x.table+'&record='+encodeURIComponent(x.r.record_id);
export function externalRow(kind,r){
 const t=EXTERNAL_TABLES[kind];if(!t)throw Error('Unknown external table');const f=r.fields||{},company=companyFromName(textOf(f[t.company]));
 const evidence=t.attachments.map(k=>[k,(f[k]||[]).map(a=>String(a.file_token||'')).filter(Boolean).sort()]);
 const requesters=(Array.isArray(f['การเงินที่ทำเรื่องเบิก'])?f['การเงินที่ทำเรื่องเบิก']:[]).map(p=>({id:String(p.id||''),name:String(p.name||'')}));
 const rawAccount=textOf(f[t.account]).trim();
 const account=eDigits(rawAccount);
 const hasPaymentPdf=kind==='partner'&&(f['เอกสารแนบ']||[]).some(a=>a.file_token&&(/\.pdf$/i.test(a.name||'')||a.type==='application/pdf'));
 const hasBankNumber=/^[0-9\s-]+$/.test(rawAccount)&&/^\d{6,20}$/.test(account);
 const usesDocument=!rawAccount||/สแกน|คิวอาร์|คิวอา|\bQR\b|pay[- ]?in|ดู.*(?:เอกสาร|ไฟล์|แนบ|pdf)/i.test(rawAccount);
 const documentPayment=hasPaymentPdf&&!hasBankNumber&&(usesDocument||!/^\d{6,20}$/.test(account));
 return {documentPayment,paymentInstructions:documentPayment?(rawAccount||'ดูวิธีชำระใน PDF แนบ'):'',requesters,createdAt:Number(f[kind==='partner'?'วันที่ทำรายการ':'Date Created']||r.created_time||0),kind,table:t.table,r,id:kind+':'+r.record_id,doc:textOf(f[t.doc]),company,name:textOf(f[t.name]),amount:Number(f[t.amount]),account:documentPayment?'':account,bank:textOf(f['ธนาคาร']),currency:kind==='dealpay'?'THB':/THB|BAHT/i.test(textOf(f['สกุลเงิน']))?'THB':'',detail:textOf(f[t.detail]),note:textOf(f[kind==='dealpay'?'เหตุผลขอคืนเงิน':'เหตุผลในการเบิกเงิน'])||(kind==='dealpay'?'ลูกค้าชำระเงินแล้วไม่สามารถใช้บริการตู้ได้':''),machine:textOf(f['ประเภทตู้']),peak:eLink(f['ลงบันทึกค่าใช้จ่ายใน PEAK']),evidence,audit:eAudit(r)};
}
export async function externalFingerprint(x){
 // file_token is stable; signed download URLs and the random display case number are not financial identity.
 const fields=[x.kind,x.table,x.r.record_id,x.company?.id||'',x.name,x.account,x.bank,x.amount,x.currency,x.detail,x.note,x.machine,x.peak,x.evidence,x.requesters];
 if(x.documentPayment)fields.push(x.paymentInstructions);
 return digest(fields);
}
// Preserve genuine pre-document decisions only when their original financial snapshot still matches.
export async function externalUpgradeAudit(owner,x){
 const a=x.audit;if(!a||a.fingerprintVersion===2||!a.accounting?.at)return x;
 const old=await digest([x.kind,x.table,x.r.record_id,x.company?.id||'',x.name,x.account,x.bank,x.amount,x.currency,x.detail,textOf(x.r.fields['เหตุผลในการเบิกเงิน']),x.machine,x.peak,x.evidence]);
 if(a.fingerprint!==old)return x;
 const upgraded={...a,fingerprintVersion:2,legacyFingerprint:a.fingerprint,fingerprint:await externalFingerprint(x),schemaUpgradedAt:Date.now(),epoch:crypto.randomUUID()};
 await eWrite(owner.env,x,{[EF.audit]:JSON.stringify(upgraded)});return x;
}
export function externalProblem(x){
 if(!x.requesters.length||x.requesters.some(p=>!p.id||!p.name))return 'ระบุพนักงานผู้ตั้งเบิกก่อน';
 if(x.kind==='dealpay'&&!x.note)return 'ระบุเหตุผลขอคืนเงินก่อน';
 if(!x.company)return 'เลือกบริษัทผู้จ่ายก่อน';
 if(!Number.isFinite(x.amount)||x.amount<=0)return 'ยอดเงินไม่ถูกต้อง';
 if(!x.name||!x.documentPayment&&(!x.bank||!/^\d{6,20}$/.test(x.account)))return 'ชื่อผู้รับ ธนาคาร หรือเลขบัญชีไม่ครบ';
 if(x.currency!=='THB')return 'รอบนี้รองรับเงินบาทเท่านั้น';
 if(!x.detail)return 'รายละเอียดรายการไม่ครบ';
 if(x.kind==='partner'&&!x.peak)return 'แนบลิงก์ PEAK เดิมก่อน';
 if(x.peak){try{const u=new URL(x.peak);if(u.protocol!=='https:'||!['doc.peakaccount.com','secure.peakaccount.com'].includes(u.hostname)||u.searchParams.get('emi')!==ePeakCompany[x.company.id])return 'ลิงก์ PEAK ไม่ตรงบริษัทผู้จ่าย';}catch{return 'ลิงก์ PEAK ไม่ถูกต้อง';}}
 if(x.kind==='dealpay'&&!x.evidence.some(([,tokens])=>tokens.length))return 'แนบหลักฐานลูกค้าจ่ายแล้วใช้ตู้ไม่ได้ก่อน';
 return '';
}
export async function externalStage(x){
 if(eClosed(x.r))return 'closed';
 if(externalProblem(x))return 'blocked';
 const a=x.audit;if(!a)return 'accounting';
 if(a.fingerprint!==await externalFingerprint(x))return 'changed';
 if(a.stage==='returned')return 'returned';
 if(!a.accounting?.at)return 'accounting';
 if(!await documentReady(x,'request',a.fingerprint))return 'documents';
 if(a.stage==='not')return 'not';
 if(!a.not?.actor||!a.not?.at)return 'blocked';
 if(a.stage==='may')return 'may';
 if(a.stage==='transfer'&&a.may?.actor&&a.may?.at)return await documentReady(x,'approved',a.fingerprint)?'transfer':'documents';
 return 'blocked';
}
const eStatus={documents:'รอสร้างเอกสาร PDF',accounting:'รอบัญชีเช็ก',not:'บัญชีเช็กแล้ว • รอนอตตรวจ',may:'นอตตรวจผ่าน • รอเมย์หรือนอตอนุมัติ',transfer:'เมย์อนุมัติแล้ว • รอนอตโอน',returned:'ส่งกลับให้บัญชีตรวจใหม่',closed:'บันทึกโอนแล้ว'};
const approvalKind=kind=>kind==='partner'||kind==='dealpay';
const permitsDelegate=x=>approvalKind(x.kind)&&!!x.audit?.epoch&&!!x.audit?.not?.actor&&!!x.audit.not.at;
async function approveExternal(owner,x,recipients,decision){
 const a=x.audit,f=x.r.fields;
 if(!permitsDelegate(x)||a.not.actor!==recipients.not||!decision.actor||
    ![recipients.not,recipients.may].includes(decision.actor)||a.may||a.paid||
    !Number.isSafeInteger(decision.at)||decision.at<a.not.at||decision.at<a.accounting.at||
    f[EF.request]||f['หลักฐานการโอน']?.length||await externalStage(x)!=='may')
  throw Error('ตรวจสอบสิทธิ์และสถานะใบขอจ่ายอีกครั้ง');
 const may={...decision};
 if(may.actor===recipients.not){
  may.delegated=true;
  await owner.ctx.storage.put('external:delegate-decision:'+a.epoch,{actor:may.actor,at:may.at,fingerprint:a.fingerprint,id:x.id});
 }
 await eStateWrite(owner.env,x,{...a,may,stage:'transfer'},{[EF.status]:'อนุมัติแล้ว • รอสร้าง PDF'});
}
const statusFor=(stage,a)=>{
 if(stage!=='transfer')return eStatus[stage];
 const who=a?.may?.delegated?'นอต':'เมย์';
 return who+'อนุมัติแล้ว • '+(a?.delivery?.transfer?.message?'ส่งแชทนอตแล้ว • ':'')+'รอนอตโอน';
};
async function eList(env,table){let out=[],page='';do{const d=await api(env,recordsPath(table)+'?page_size=500'+(page?'&page_token='+encodeURIComponent(page):''));out.push(...d.items||[]);page=d.has_more?d.page_token:'';}while(page);return out;}
export async function externalSnapshot(env){return (await Promise.all(Object.entries(EXTERNAL_TABLES).map(async([kind,t])=>(await eList(env,t.table)).map(r=>externalRow(kind,r))))).flat();}
async function eFresh(env,x){return externalRow(x.kind,(await api(env,recordsPath(x.table)+'/'+x.r.record_id)).record);}
async function eWrite(env,x,fields){await api(env,recordsPath(x.table)+'/'+x.r.record_id,'PUT',{fields});Object.assign(x.r.fields,fields);x.audit=eAudit(x.r);}
async function eStateWrite(env,x,a,extra={}){await eWrite(env,x,{[EF.audit]:JSON.stringify(a),[EF.status]:statusFor(a.stage,a)||'รอบัญชีเช็ก',[EF.not]:!!a.not,[EF.may]:!!a.may,...extra});}
export async function externalAccounting(owner,row){
 const x=await eFresh(owner.env,row);if(x.r.fields[EF.request]!==true)return x;
 const problem=externalProblem(x);if(eClosed(x.r)||problem){await eWrite(owner.env,x,{[EF.request]:false,[EF.status]:eClosed(x.r)?eStatus.closed:'ยังไม่ส่ง • '+problem});return x;}
 const fingerprint=await externalFingerprint(x),old=x.audit;
 if(!await documentReady(x,'request',fingerprint))return x;
 if(old?.fingerprint===fingerprint&&['may','transfer'].includes(old.stage)){
  await eWrite(owner.env,x,{[EF.request]:false,[EF.status]:statusFor(old.stage,old)});return x;
 }
 const at=Date.now(),a={version:1,fingerprintVersion:2,stage:'not',fingerprint,epoch:crypto.randomUUID(),accounting:{at,actor:'บัญชีตรวจผ่านจากช่องคำสั่งในตาราง'},history:[...(old?.history||[]),...(old?[{stage:old.stage,accounting:old.accounting,not:old.not,may:old.may,fingerprint:old.fingerprint}]:[])].slice(-10)};
 await eStateWrite(owner.env,x,a,{[EF.request]:false,[EF.delivery]:'รอส่งให้นอต'});return x;
}
async function eSend(env,to,c,key){const d=await api(env,'im/v1/messages?receive_id_type=open_id','POST',{receive_id:to,msg_type:'interactive',content:JSON.stringify(c),uuid:(await digest(key)).slice(0,50)});if(!d.message_id)throw Error('ส่งไม่สำเร็จ: ไม่มีรหัสข้อความ');return d.message_id;}
async function ePatch(owner,key,saved,c){const hash=await digest(c);if(saved.renderHash===hash)return;await api(owner.env,'im/v1/messages/'+encodeURIComponent(saved.message),'PATCH',{content:JSON.stringify(c)});saved.renderHash=hash;await owner.ctx.storage.put(key,saved);}
const eDocumentUrl=(x,nonce,stage,env)=> (env?.WORKER_URL||'https://accsp2026.organization-23c.workers.dev')+'/?act=external-document&k='+encodeURIComponent(nonce)+'&id='+encodeURIComponent(x.id)+'&stage='+stage;
function eDescription(x){return '**'+eMd(EXTERNAL_TABLES[x.kind].label)+' • '+eMd(x.r.fields[ED.number]||x.doc)+'**\n'+eMd(x.company?.name||'ยังไม่ระบุบริษัท')+'\n'+eMd(x.detail)+(x.machine?' • '+eMd(x.machine):'')+'\nผู้รับ: '+eMd(x.name)+' • **'+eMoney(x.amount)+' '+x.currency+'**\n'+eMd(x.bank)+' • '+eMd(x.paymentInstructions||x.account)+'\n'+(x.peak?'[ดู PEAK เดิม]('+x.peak+') | ':'')+'[เปิดรายการและหลักฐาน]('+eUrl(x)+')';}
async function eRender(saved,all){
 const elements=[ePara(saved.recovery?'ตารางถูกติ๊กแล้ว แต่ยังไม่มีผลอนุมัติในระบบ ตรวจรายการก่อนยืนยันในชื่อนอต • ยังไม่มีการโอนเงิน':saved.delegate?'อนุมัติคู่ค้า / DEALPAY ในชื่อนอต • การอนุมัติยังไม่ใช่การโอนเงิน': 'บัญชีเช็ก → นอตตรวจ → เมย์หรือนอตอนุมัติ → กลับนอตโอน\nปุ่มใช้ได้เฉพาะ'+(saved.stage==='not'?'นอต':'เมย์')+' • การอนุมัติยังไม่ใช่การโอนเงิน')];let pending=0;
 for(const sig of saved.signatures){const x=all.find(r=>r.id===sig.id);if(!x){elements.push(ePara('รายการต้นทางไม่พบ'));continue;}
  elements.push(ePara(eDescription(x)+'\n[เปิดใบขอจ่าย PDF]('+eDocumentUrl(x,saved.nonce,'request')+')'));const stage=await externalStage(x),same=x.audit?.epoch===sig.epoch&&await externalFingerprint(x)===sig.fingerprint;
  if(same&&stage==='documents'&&x.audit?.may?.actor)elements.push(ePara('อนุมัติแล้ว • รอสร้าง PDF'));
  else if(!same||['changed','blocked','documents'].includes(stage))elements.push(ePara('⚠️ ข้อมูลเปลี่ยนหรือไม่ครบ ให้บัญชีตรวจใหม่'));
  else if(stage!==saved.stage)elements.push(ePara('✅ '+(statusFor(stage,x.audit)||'สถานะเปลี่ยนแล้ว')));
  else {pending++;if(saved.errors?.[x.id])elements.push(ePara('⚠️ '+eMd(saved.errors[x.id])));elements.push({tag:'action',actions:[eButton(saved.stage==='not'?'ตรวจผ่าน → ส่งเมย์':'อนุมัติ → ส่งนอตรอโอน',{externalFinance:true,nonce:saved.nonce,action:'accept',id:x.id}),eButton('ส่งกลับบัญชี',{externalFinance:true,nonce:saved.nonce,action:'return',id:x.id})]});}
 }
 elements.splice(1,0,ePara('เหลือให้ตรวจ '+pending+' / '+saved.signatures.length+' รายการ'));
 if(pending>1)elements.push({tag:'action',actions:[{...eButton((saved.stage==='not'?'ตรวจผ่าน':'อนุมัติ')+'ที่เหลือ '+pending+' รายการ',{externalFinance:true,nonce:saved.nonce,action:'accept-all'}),type:'primary',confirm:{title:ePlain('ยืนยัน '+pending+' รายการ'),text:ePlain('ตรวจเอกสาร บริษัท ยอด และบัญชีผู้รับครบแล้ว')}}]});
 return {card:eCard(saved.recovery?'คู่ค้า / DEALPAY • ยืนยันรายการค้างจากตาราง':saved.delegate?'คู่ค้า / DEALPAY • นอตอนุมัติ':saved.stage==='not'?'คู่ค้า / DEALPAY • รอนอตตรวจ':'คู่ค้า / DEALPAY • รอเมย์อนุมัติ',elements,saved.stage==='not'?'blue':'purple'),pending};
}
const eTransferUrl=(saved,env)=>(env.WORKER_URL||'https://accsp2026.organization-23c.workers.dev')+'/?act=external-transfers&k='+encodeURIComponent(saved.nonce);
const transferSummary=x=>x.kind==='internal'?x.summary:expenseSummary([x.detail],x.note);
const transferLabel=kind=>kind==='internal'?'เบิกภายใน':EXTERNAL_TABLES[kind].label;
const transferTotals=rows=>[...new Set(rows.map(x=>x.currency))].map(currency=>eMoney(rows.filter(x=>x.currency===currency).reduce((s,x)=>s+Math.round(x.amount*100),0)/100)+' '+currency).join(' + ')||'0.00 THB';
export function externalTransferCard(saved,rows,env){
 const groups=new Map();
 for(const x of rows){if(!groups.has(x.company.id))groups.set(x.company.id,[]);groups.get(x.company.id).push(x);}
 const elements=[ePara('**รอโอน '+rows.length+' รายการ • รวม '+transferTotals(rows)+'**\n'+(saved.unified?'เบิกภายใน '+rows.filter(x=>x.kind==='internal').length+' รายการ • ':'')+'คู่ค้า '+rows.filter(x=>x.kind==='partner').length+' รายการ • DEALPAY '+rows.filter(x=>x.kind==='dealpay').length+' รายการ'),ePara(rows.length?'อนุมัติแล้ว • ตรวจบริษัทผู้จ่ายก่อนโอน\nแนบสลิปสำเร็จแล้ว ระบบติ๊กรายการสำเร็จอัตโนมัติ':'ไม่มีรายการที่อนุมัติแล้วรอโอนในขณะนี้')];
 for(const group of groups.values())elements.push(ePara('**'+eMd(group[0].company.name)+'**\n'+group.length+' รายการ • '+transferTotals(group)));
 let shown=0;
 for(const group of groups.values())for(const x of group){
  const item=ePara('**'+(shown+1)+'. '+eMd(x.name)+' • '+eMoney(x.amount)+' '+x.currency+'**\n'+x.company.id+' • '+eMd(transferLabel(x.kind))+' • '+eMd(textOf(x.r.fields[ED.number])||x.doc)+'\n'+eMd(x.bank)+' • '+eMd(x.paymentInstructions||x.account)+'\nรายการ: '+eMd(transferSummary(x))+'\n[PDF รวมไฟล์แนบ]('+(x.pdf||eDocumentUrl(x,saved.nonce,'approved',env))+') | [เปิดรายการ / หลักฐาน]('+eUrl(x)+')'+(x.r.fields['หลักฐานการโอน']?.length?'\n⚠️ มีหลักฐานโอนแล้ว ตรวจสอบก่อนโอนซ้ำ':''));
  // Keep one card even for a large queue; the portal always contains every current row.
  if(shown>=30||new TextEncoder().encode(JSON.stringify([...elements,item])).length>23000)continue;
  elements.push(item);shown++;
 }
 if(shown<rows.length)elements.push(ePara('แสดง '+shown+' จาก '+rows.length+' รายการ • เปิดรายการรอโอนทั้งหมดด้านล่าง'));
 elements.push({tag:'action',actions:[{...eButton('เปิดรายการรอโอนทั้งหมด / แนบสลิป',null,eTransferUrl(saved,env)),type:'primary'}]});
 return eCard(saved.unified?'รายการรอโอนทั้งหมด • นอต':'คู่ค้า / DEALPAY • รอนอตโอน',elements,rows.length?'green':'grey');
}
async function eTransferSummary(owner,all,recipient,unified=false){
 const store=owner.ctx.storage,rows=[];
 for(const x of all)if(await externalStage(x)==='transfer')rows.push(x);
 const externalCount=rows.length;
 if(unified){
  let internal=await groupedInternalTransfers(owner);
  try{if(await reconcileAttachedSlip(owner,internal,recipient))internal=await groupedInternalTransfers(owner);}
  catch(e){console.log('ATTACHED_SLIP_RETRY',e.message);}
  for(const x of internal)rows.push({...x,company:x.source.j.company,r:x.source.r,table:SUMMARY});
 }
 rows.sort((a,b)=>a.company.id.localeCompare(b.company.id)||a.kind.localeCompare(b.kind)||a.id.localeCompare(b.id));
 const pointer=await store.get('external:transfer-summary'),keys=[...new Set([pointer,...await store.get('external:active:transfer')||[]].filter(Boolean))],existing=[];
 for(const key of keys){const saved=await store.get(key);if(saved)existing.push({key,saved});}
 const valid=existing.filter(({saved})=>!saved.retired&&saved.stage==='transfer'&&saved.recipient===recipient&&Date.now()-saved.created<7*86400000);
 let current=valid.find(x=>x.key===pointer)||valid.sort((a,b)=>b.saved.created-a.saved.created)[0],sends=0;
 if(!current&&rows.length){const nonce=crypto.randomUUID();current={key:'external:card:transfer:summary:'+nonce,saved:{version:1,stage:'transfer',recipient,nonce,created:Date.now()}};}
 if(current){
  const {key,saved}=current;saved.summary=true;saved.unified=unified;saved.signatures=await Promise.all(rows.map(async x=>({id:x.id,fingerprint:x.kind==='internal'?await fingerprint(x.r,x.source.j):await externalFingerprint(x),epoch:x.kind==='internal'?x.source.j.approvedPdf:x.audit?.epoch})));
  // Persist the same nonce before delivery, so a retry cannot create another summary.
  await store.put(key,saved);await store.put('external:nonce:'+saved.nonce,key);await store.put('external:transfer-summary',key);
  for(const row of rows)if(row.kind==='internal')row.pdf=eDocumentUrl({...row,id:'internal:'+row.id},saved.nonce,'approved',owner.env);
  const card=externalTransferCard(saved,rows,owner.env);
  // New approvals must produce a new message notification, not only edit an old card.
  // Keep an outbox key across retries, including response loss after Lark accepts POST.
  const identities=await Promise.all(saved.signatures.map(s=>digest([s.id,s.fingerprint,s.epoch])));
  const known=new Set(saved.notifiedIdentities||[]),added=identities.filter(id=>!known.has(id));
  if(rows.length&&(!saved.message||added.length)){
   if(!saved.notification){saved.notification={key:key+':delivery:'+crypto.randomUUID(),identities};await store.put(key,saved);}
   const oldMessage=saved.message;
   const message=await eSend(owner.env,recipient,card,saved.notification.key);
   saved.message=message;saved.sentAt=Date.now();saved.renderHash=await digest(card);
   saved.notifiedIdentities=saved.notification.identities||[];delete saved.notification;await store.put(key,saved);sends++;
   // A lost POST response may be deduplicated to the earlier payload. Refresh it
   // before marking any arrivals since that attempt as successfully delivered.
   saved.renderHash='';await ePatch(owner,key,saved,card);
   saved.notifiedIdentities=identities;await store.put(key,saved);
   if(oldMessage&&oldMessage!==message){try{await api(owner.env,'im/v1/messages/'+encodeURIComponent(oldMessage),'PATCH',{content:JSON.stringify(eCard('รายการรอโอนมีการอัปเดตแล้ว',[ePara('ใช้การ์ดล่าสุด หรือ[เปิดรายการรอโอนทั้งหมด]('+eTransferUrl(saved,owner.env)+')')],'grey'))});}catch(e){console.log('TRANSFER_OLD_CARD_PATCH_RETRY',e.message);}}
  }else{
   saved.notifiedIdentities=identities;await store.put(key,saved);
   await ePatch(owner,key,saved,card);
  }
 }
 // Only record a receipt after a successful send/patch of the current queue.
 if(current?.saved.message&&current.saved.sentAt){
  const {message,sentAt}=current.saved;
  for(const row of rows){
   if(!approvalKind(row.kind)||row.audit?.delivery?.transfer||!row.audit?.may?.source||
      row.audit.may.at>sentAt)continue;
   try{
    const fresh=await eFresh(owner.env,row),a=fresh.audit;
    if(a?.epoch!==row.audit.epoch||a.fingerprint!==row.audit.fingerprint||a.delivery?.transfer||
       a.may?.at!==row.audit.may.at||a.may.actor!==row.audit.may.actor||await externalStage(fresh)!=='transfer')continue;
    const updated={...a,delivery:{...a.delivery,transfer:{message,at:sentAt,recipient}}};
    await eWrite(owner.env,fresh,{[EF.audit]:JSON.stringify(updated),[EF.status]:statusFor('transfer',updated)});
    Object.assign(row,fresh);
   }catch(error){console.log('PARTNER_TRANSFER_RECEIPT_RETRY',row.id,String(error.message));}
  }
 }
 for(const {key,saved} of existing){
  if(key===current?.key)continue;
  if(saved.message)await ePatch(owner,key,saved,eCard('รวมรายการรอโอนแล้ว',[ePara('รายการจากการ์ดนี้รวมอยู่ในการ์ดรอนอตโอนล่าสุดแล้ว'+(current&&saved.recipient===recipient?'\n[เปิดรายการรอโอนทั้งหมด]('+eTransferUrl(current.saved,owner.env)+')':''))],'grey'));
  saved.retired=true;await store.put(key,saved);
 }
 await store.put('external:active:transfer',current?[current.key]:[]);
 if(unified){
  for(const key of await store.get('active:transfer')||[]){const saved=await store.get(key);if(!saved)continue;
   if(saved.message)await ePatch(owner,key,saved,eCard('รวมรายการรอโอนแล้ว',[ePara('เบิกภายใน คู่ค้า และ DEALPAY อยู่ในการ์ดเดียวแล้ว'+(current&&saved.recipient===recipient?'\n[เปิดรายการรอโอนทั้งหมด]('+eTransferUrl(current.saved,owner.env)+')':''))],'grey'));
   saved.retired=true;saved.mergedInto=current?.key;await store.put(key,saved);
  }
  await store.put('active:transfer',[]);
  console.log('UNIFIED_TRANSFERS',JSON.stringify({count:rows.length,internal:rows.length-externalCount,external:externalCount,totals:transferTotals(rows),cards:current?1:0}));
 }
 return {count:externalCount,sends,cards:current?1:0};
}
async function eReceipt(owner,saved,all){
 const deliveryRole=saved.delegate?'delegate':saved.stage;
 if(!['not','may'].includes(saved.stage)||!saved.message||!saved.sentAt)return;
 for(const sig of saved.signatures){const x=all.find(r=>r.id===sig.id);if(!x||x.audit?.epoch!==sig.epoch||await externalFingerprint(x)!==sig.fingerprint)continue;
  if(x.audit.delivery?.[deliveryRole]?.message===saved.message)continue;
  if(saved.recovery){
   if(!saved.delegate||x.kind!=='dealpay'||x.audit.delivery?.delegate||x.audit.stage!=='may')continue;
   const fresh=await eFresh(owner.env,x),a=fresh.audit;
   if(a?.epoch!==sig.epoch||a.fingerprint!==sig.fingerprint||a.delivery?.delegate||a.may||a.paid||
      a.not?.actor!==saved.recipient||await externalStage(fresh)!=='may')continue;
   const receipt={message:saved.message,at:saved.sentAt,recovery:true};
   await eWrite(owner.env,fresh,{[EF.audit]:JSON.stringify({...a,delivery:{...a.delivery,delegate:receipt}})});
   Object.assign(x,fresh);continue;
  }
  x.audit.delivery={...x.audit.delivery,[deliveryRole]:{message:saved.message,at:saved.sentAt}};
  const at=new Date(saved.sentAt).toLocaleString('en-GB',{timeZone:'Asia/Bangkok',hour12:false});
  await eWrite(owner.env,x,{[EF.audit]:JSON.stringify(x.audit),...(saved.stage==='not'?{[EF.delivery]:'ส่งแล้ว • '+at}:{})});
 }
}
async function deliverReviewRoute(owner,all,recipients,route,budget,counts){
 let sends=0;

  const delegate=route==='delegate',stage=delegate?'may':route;
  const recipient=route==='may'?recipients.may:recipients.not,active=[],covered=new Set();
  for(const key of await owner.ctx.storage.get('external:active:'+route)||[]){
   const saved=await owner.ctx.storage.get(key);if(!saved?.message)continue;
   let pending;
   const render=await eRender(saved,all);pending=render.pending;
   try{await ePatch(owner,key,saved,render.card);}catch(error){console.log('EXTERNAL_CARD_REFRESH_ERROR',route,String(error.message));}
   await eReceipt(owner,saved,all);
   if(pending&&saved.recipient===recipient&&Date.now()-saved.created<7*86400000){active.push(key);for(const s of saved.signatures){const x=all.find(r=>r.id===s.id);if(x&&x.audit?.epoch===s.epoch&&await externalFingerprint(x)===s.fingerprint&&await externalStage(x)===stage)covered.add(x.id);}}
   else {saved.retired=true;await owner.ctx.storage.put(key,saved);}
  }
  const remaining=[];for(const x of all)if((!delegate||(permitsDelegate(x)&&x.audit.not.actor===recipients.not))&&await externalStage(x)===stage){if(!delegate)counts[stage]++;if(!covered.has(x.id)&&!(delegate&&x.kind==='dealpay'&&pendingTableApproval(x,recipients)))remaining.push(x);}
  remaining.sort((a,b)=>a.kind.localeCompare(b.kind)||a.company.id.localeCompare(b.company.id)||a.id.localeCompare(b.id));
  for(let i=0;i<remaining.length&&sends<budget;i+=5){
   const rows=remaining.slice(i,i+5),signatures=await Promise.all(rows.map(async x=>({id:x.id,fingerprint:await externalFingerprint(x),epoch:x.audit.epoch})));
   const key='external:card:'+route+':'+await digest([signatures,recipient,Math.floor(Date.now()/(7*86400000))]);let saved=await owner.ctx.storage.get(key);
   if(!saved){saved={version:1,stage,delegate,recipient,signatures,nonce:crypto.randomUUID(),created:Date.now()};await owner.ctx.storage.put(key,saved);await owner.ctx.storage.put('external:nonce:'+saved.nonce,key);}
   if(!saved.message){const c=(await eRender(saved,rows)).card;saved.message=await eSend(owner.env,recipient,c,key);saved.sentAt=Date.now();saved.renderHash=await digest(c);await owner.ctx.storage.put(key,saved);sends++;}
   await eReceipt(owner,saved,all);active.push(key);
  }
  await owner.ctx.storage.put('external:active:'+route,active);
 return sends;
}
function pendingTableApproval(x,recipients){
 const a=x.audit,f=x.r.fields;
 return permitsDelegate(x)&&a.stage==='may'&&a.not.actor===recipients.not&&!a.may&&!a.paid&&
  f[EF.may]===true&&f[EF.not]===true&&!f[EF.request]&&!f['หลักฐานการโอน']?.length;
}
// Request authenticated confirmation once per submission if a table event was lost.
// Never infer approval or an actor from a checkbox.
async function recoverTableApprovals(owner,all,recipients){
 const db=owner.ctx.storage,recipient=recipients.not;
 if(!recipient)return;
 const activeKey='external:active:delegate',pending=[];
 for(const x of all){
  if(!pendingTableApproval(x,recipients)||await externalStage(x)!=='may')continue;
  const mark='external:recheck:'+await digest([x.id,x.audit.epoch,x.audit.fingerprint,recipient]);
  if(await db.get(mark))continue;
  pending.push({mark,sig:{id:x.id,epoch:x.audit.epoch,fingerprint:x.audit.fingerprint}});
  if(pending.length===5)break;
 }
 if(!pending.length)return;
 const signatures=pending.map(p=>p.sig),key='external:recovery:'+await digest([recipient,signatures]);
 let saved=await db.get(key);
 if(!saved){
  saved={version:1,stage:'may',delegate:true,recovery:true,recipient,signatures,nonce:crypto.randomUUID(),created:Date.now()};
  await db.put(key,saved);
 }
 await db.put('external:nonce:'+saved.nonce,key);
 if(!saved.message){
  const {card}=await eRender(saved,all);
  saved.message=await eSend(owner.env,recipient,card,key);
  saved.sentAt=Date.now();saved.renderHash=await digest(card);await db.put(key,saved);
 }
 const active=await db.get(activeKey)||[];
 if(!active.includes(key))await db.put(activeKey,[...active,key]);
 await db.put(Object.fromEntries(pending.map(p=>[p.mark,key])));
}
export async function externalTick(owner,{unified=false}={}){
 if(owner.env.FINANCE_ENABLED!=='true')return {disabled:true};
 await retryTableEdits(owner);
 const subscriptionKey='external:table-events:v2:'+CFG.BASE_TOKEN;
 if(!await owner.ctx.storage.get(subscriptionKey)){
  try{await api(owner.env,'drive/v1/files/'+CFG.BASE_TOKEN+'/subscribe?file_type=bitable','POST');await owner.ctx.storage.put(subscriptionKey,true);}
  catch(e){console.log('PARTNER_TABLE_EVENT_SUBSCRIPTION_ERROR',String(e.message));}
 }
 const all=await externalSnapshot(owner.env),recipients=await people(owner.env);
 if(Date.now()<Date.parse('2026-12-25T14:00:00+07:00')){
  const db=owner.ctx.storage,verified=["2b3637a2a59e0e906a9acfafb6f0b2364d6d5045d44edd1c51ba53dc4c00e03f","4339b99aae8d5e429a208cffe915b969d81ae9d1ebb62e25692acca4c63bb069","94d5c94218be5de5f2852b2fef0a59c430332e82d2e2bc3c5dc096de5357827e","d42334777cb0cfe0f7d1602d3a2303db3b938838080f5d0aa75c927050034f6c","a22edb368d5a047c370bcba650374316c523e145dd9eace50be9d4f18efad073","cef62418a789f25814a5c68c26d3f1bc6913ec3bb250bbb477268082f84d12ea","5acb2da483ad7a18a3d1003a37622837cdd4bcbc2f06fd786bbe19514263ed62","0de1beeb062fe3c756df741788e6ebab66422b367e02da8877da28cc6b4fc4cb"];
  const binding=(r,j)=>digest([j.docNo,Math.round(Number(r.fields['ยอดรวม'])*100),j.items?.length]);
  for(const item of await snapshot(owner.env)){
   const {j}=item;if(!j||!item.r.fields.Approve)continue;
   const i=verified.indexOf(await binding(item.r,j));
   if(i<0||await db.get('internal:table-approval:'+item.r.record_id))continue;
   const r=(await api(owner.env,recordsPath(SUMMARY)+'/'+item.r.record_id)).record,f=r.fields;
   const minute='2026-12-25T09:'+(i===7?'50':'44')+':00+07:00',at=Date.parse(minute);
   if(!recipients.not||f.Approve!==true||f[EF.not]!==true||f.Reject||f['ขอแก้ไข']||f['หลักฐานการโอน']?.length||
      j.approvedPdf||await binding(r,j)!==verified[i]||!f[DELIVERY_AT]||
      Math.max(Number(f[DELIVERY_AT]),Number(f['เวลาบัญชีตรวจผ่าน']),Number(f['เวลาขอส่งให้นอตซ้ำ']||0))>at||
      await checkedStage({...r,fields:{...f,Approve:false,[EF.not]:false}},j)!=='not')continue;
   const hash=await fingerprint(r,j);
   if(textOf(f['ข้อมูลที่นอตตรวจผ่าน'])&&textOf(f['ข้อมูลที่นอตตรวจผ่าน'])!==hash)continue;
   const proof={actor:recipients.not,source:'lark_table_history_recovery',recoveredAt:Date.now()};
   if(!f['เวลานอตตรวจผ่าน']||!f['ผู้ตรวจสอบก่อนอนุมัติ']||!textOf(f['ข้อมูลที่นอตตรวจผ่าน'])){
    const fields={'ผู้ตรวจสอบก่อนอนุมัติ':'นอต (NOT)','เวลานอตตรวจผ่าน':at,'ข้อมูลที่นอตตรวจผ่าน':hash};
    await db.put('internal:review-history:'+r.record_id,{...proof,observedEditMinute:minute,fingerprint:hash});
    await api(owner.env,recordsPath(SUMMARY)+'/'+r.record_id,'PUT',{fields});Object.assign(f,fields);
   }
   const observedEditMinute='2026-12-25T09:52:00+07:00';
   await recordTableApproval(owner,r,j,recipients,{...proof,at:Date.parse(observedEditMinute),observedEditMinute});
  }
 }
 const counts={not:0,may:0,transfer:0};
 const maySends=await deliverReviewRoute(owner,all,recipients,'may',4,counts);
 let enabledAt=await owner.ctx.storage.get('external:documents-enabled-at');if(!enabledAt){enabledAt=Date.now();await owner.ctx.storage.put('external:documents-enabled-at',enabledAt);}
 // Process accounting commands before routine PDF refreshes. Rotate pending commands
 // so one unreadable attachment cannot monopolize the document budget.
 const commands=all.filter(x=>x.r.fields[EF.request]===true);
 const cursor=await owner.ctx.storage.get('external:document-command-cursor');
 const start=(commands.findIndex(x=>x.id===cursor)+1)%Math.max(1,commands.length);
 const queue=[...commands.slice(start),...commands.slice(0,start),...all.filter(x=>x.r.fields[EF.request]!==true)];
 let documentBudget=4,lastCommand;
 const refreshed=[];

 const services={fingerprint:externalFingerprint,fresh:x=>eFresh(owner.env,x),write:(x,f)=>eWrite(owner.env,x,f),url:eUrl};
 for(let x of queue){
  if(x.audit)x=await externalUpgradeAudit(owner,x);const eligible=!!(x.r.fields[EF.status]||x.r.fields[EF.request]||x.r.fields[ED.number]||x.createdAt>=enabledAt);
  if(eligible&&(!eClosed(x.r)||x.audit?.paid)){
   const problem=externalProblem(x);let status='';
   if(problem)status='รอข้อมูล: '+problem;
   else {try{
    const hash=await externalFingerprint(x);
    if(!await documentCurrent(x,'request',hash)&&documentBudget>0){documentBudget--;if(x.r.fields[EF.request]===true)lastCommand=x.id;x=await ensureExternalDocument(owner,x,'request',services);}
    if(x.audit?.fingerprint===hash&&x.audit?.not?.actor&&x.audit?.may?.actor){
     const stage=x.audit.paid?'paid':'approved';if(!await documentCurrent(x,stage,hash)&&documentBudget>0){documentBudget--;x=await ensureExternalDocument(owner,x,stage,services);}
    }
   }catch(e){status='สร้าง PDF ไม่สำเร็จ: '+String(e.message).slice(0,180);console.log('EXTERNAL_DOCUMENT_ERROR',x.id,String(e.message));}}
   if(status&&textOf(x.r.fields[ED.status])!==status)await eWrite(owner.env,x,{[ED.status]:status});
  }
  if(x.r.fields[EF.request]===true)x=await externalAccounting(owner,x);
  refreshed.push(x);
  if(x.r.fields[EF.request]===true){
   const error=textOf(x.r.fields[ED.status]);
   const progress='รับคำสั่งบัญชีแล้ว • '+(error.startsWith('สร้าง PDF ไม่สำเร็จ')?error:'รอใบขอจ่าย PDF ฉบับล่าสุด');
   if(textOf(x.r.fields[EF.status])!==progress)await eWrite(owner.env,x,{[EF.status]:progress});
   continue;
  }
  if(!x.audit)continue;const stage=await externalStage(x);
  // Avoid a second write while waiting for the delivery receipt.
  if(approvalKind(x.kind)&&stage==='transfer'&&x.audit.may?.source&&!x.audit.delivery?.transfer)continue;
  if(stage==='documents'&&x.audit.may?.actor&&x.audit.stage==='transfer'&&textOf(x.r.fields[EF.status])==='อนุมัติแล้ว • รอสร้าง PDF')continue;
  const status=stage==='changed'?'ข้อมูลรายการเปลี่ยน • ให้บัญชีตรวจใหม่':stage==='blocked'?'ข้อมูลไม่ครบ • '+externalProblem(x):statusFor(stage,x.audit);
  if(status&&textOf(x.r.fields[EF.status])!==status)await eWrite(owner.env,x,{[EF.status]:status,...(['changed','blocked'].includes(stage)?{[EF.not]:false,[EF.may]:false}:{})});
 }
 if(lastCommand)await owner.ctx.storage.put('external:document-command-cursor',lastCommand);
 all.splice(0,all.length,...refreshed);
 const transfer=await eTransferSummary(owner,all,recipients.not,unified);
 let sends=transfer.sends+maySends;counts.transfer=transfer.count;
 for(const route of ['delegate','not'])sends+=await deliverReviewRoute(owner,all,recipients,route,Math.max(0,4-sends),counts);
 try{await recoverTableApprovals(owner,all,recipients);}catch(e){console.log('PARTNER_RECHECK_ERROR',String(e.message));}
 const transferCards=transfer.cards;await owner.ctx.storage.put('external:lastPoll',{at:Date.now(),counts,sends,transferCards});console.log('EXTERNAL_FINANCE_POLL',JSON.stringify({counts,sends,transferCards}));return {ok:true,counts,sends,transferCards};
}
// Lark supplies the editor and the changed fields in its authenticated record event.
export function isPartnerReviewEvent(env,body){
 const h=body?.header,e=body?.event;
 return env.FINANCE_ENABLED==='true'&&!!env.LARK_VERIFICATION_TOKEN&&
  h?.token===env.LARK_VERIFICATION_TOKEN&&h.app_id===CFG.LARK_APP_ID&&
  h.event_type==='drive.file.bitable_record_changed_v1'&&!!h.event_id&&
  e?.file_type==='bitable'&&e.file_token===CFG.BASE_TOKEN&&[EXTERNAL_TABLES.partner.table,EXTERNAL_TABLES.dealpay.table,SUMMARY].includes(e.table_id);
}
async function recordTableApproval(owner,r,j,recipients,decision){
 const f=r.fields,actor=decision.actor,reviewedAt=Number(f['เวลานอตตรวจผ่าน']),accountingAt=Number(f['เวลาบัญชีตรวจผ่าน']);
 if(!j||!actor||![recipients.not,recipients.may].includes(actor)||!Number.isSafeInteger(decision.at)||
    f.Approve!==true||f['ขอแก้ไข']||f['หลักฐานการโอน']?.length||f.Reject||j.approvedPdf||
    !reviewedAt||!accountingAt||decision.at<Math.max(reviewedAt,accountingAt,Number(f['เวลาขอส่งให้นอตซ้ำ']||0))||
    await checkedStage({...r,fields:{...f,Approve:false}},j)!=='may')return false;
 const hash=await fingerprint(r,j),key='internal:table-approval:'+r.record_id;
 const old=await owner.ctx.storage.get(key);
 if(old&&old.at>=decision.at)return false;
 await owner.ctx.storage.put(key,{...decision,reviewedAt,accountingAt,fingerprint:hash});
 return true;
}
function tableChecked(value){
 if(typeof value==='string'){try{value=JSON.parse(value)}catch{return false}}
 return value===true||value==='true'||value===1;
}
const editPrefix='finance:verified-edit:v1:';
async function retryTableEdits(owner){
 const db=owner.ctx.storage;
 const items=await db.list({prefix:editPrefix,limit:12});
 for(const [key,body] of items){
  if(Date.now()-body.receivedAt>86400000){await db.delete(key);continue;}
  try{await applyTableEdit(owner,body);await db.delete(key)}
  catch(err){console.log('TABLE_EDIT_PENDING',body.header.event_id,String(err.message).slice(0,120))}
 }
}
export async function externalTableReview(owner,body){
 if(!isPartnerReviewEvent(owner.env,body))return;
 const {event_id,create_time}=body.header;
 const e=body.event;
 if(!e.operator_id?.open_id||!Array.isArray(e.action_list))return;
 // Keep only event metadata and checkbox or attachment deltas; never store webhook credentials.
 const actions=[];
 for(const a of e.action_list){
  if(a.action!=='record_edited'||!Array.isArray(a.after_value))continue;
  const after_value=a.after_value.filter(v=>tableChecked(v.field_value)||String(v.field_value).includes('file_token')||String(v.field_value).includes('"token"'));
  if(after_value.length)actions.push({action:a.action,record_id:a.record_id,after_value,before_value:a.before_value?.filter(v=>after_value.some(w=>w.field_id===v.field_id))});
 }
 if(!actions.length)return;
 const db=owner.ctx.storage;
 const key=editPrefix+event_id;
 const item={receivedAt:Date.now(),header:{event_id,create_time},event:{operator_id:{open_id:e.operator_id.open_id},update_time:e.update_time,table_id:e.table_id,action_list:actions}};
 if(JSON.stringify(item).length<20000)await db.put(key,item);
 try{await applyTableEdit(owner,item);await db.delete(key)}
 catch(err){console.log('TABLE_EDIT_FAILED',event_id,String(err.message).slice(0,120));throw err}
}
async function applyTableEdit(owner,body){
 const e=body.event,actor=e.operator_id?.open_id,raw=Number(e.update_time||body.header.create_time);
 const at=raw<1e11?raw*1000:raw>=1e15?Math.floor(raw/1000):raw;
 if(!actor||!Number.isSafeInteger(at)||at<=0||at>Date.now()+60000)return;
 const recipients=await people(owner.env),role=actor===recipients.not?'not':actor===recipients.may?'may':null;
 if(!role)return;
 const table=e.table_id;

 const fields=await api(owner.env,recordsPath(table).replace(/\/records$/,'/fields')+'?page_size=100');
 const field=fields.items.find(f=>f.field_name===EF[role]&&f.type===7)?.field_id;
 const slipField=table===SUMMARY&&fields.items.find(f=>f.field_name==='หลักฐานการโอน'&&f.type===17)?.field_id;
 const approvalKindForTable=table===EXTERNAL_TABLES.partner.table?'partner':table===EXTERNAL_TABLES.dealpay.table?'dealpay':null;
 const approvalField=fields.items.find(f=>f.field_name===(table===SUMMARY?'Approve':EF.may)&&f.type===7)?.field_id;
 if(!field&&!slipField&&!approvalField)return;
 let internal,notifyMay=false;
 for(const action of e.action_list||[]){
  if(action.action!=='record_edited'||!/^rec[a-zA-Z0-9]+$/.test(action.record_id))continue;
  if(slipField){
   const changed=action.after_value?.find(v=>v.field_id===slipField);
   if(changed){
    const tokens=value=>{
     try{const parsed=typeof value==='string'?JSON.parse(value):value;
      return Array.isArray(parsed)?parsed.map(a=>a.file_token||a.token).filter(Boolean):[];
     }catch{return [];}
    };
    const next=tokens(changed.field_value),previous=tokens(action.before_value?.find(v=>v.field_id===slipField)?.field_value);
    if(next.length===1&&!previous.includes(next[0])){
     const row=(await groupedInternalTransfers(owner)).find(r=>r.id===action.record_id);
     if(row&&row.hasSlip&&at>=Number(row.source.r.fields['เวลานอตตรวจผ่าน']||0))
      await settleAttachedSlip(owner,row,actor,next[0]);
    }
   }
  }
  if(approvalField){
   const changed=list=>tableChecked(list?.find(v=>v.field_id===approvalField)?.field_value);
   if(changed(action.after_value)&&!changed(action.before_value)){
    if(table===SUMMARY){
     internal??=await snapshot(owner.env);
     const item=internal.find(v=>v.r.record_id===action.record_id);
     if(item?.j){
      const r=(await api(owner.env,recordsPath(table)+'/'+action.record_id)).record;
      const saved=await recordTableApproval(owner,r,item.j,recipients,{actor,at,source:'lark_table',eventId:body.header.event_id});
      if(!saved&&r.fields.Approve&&r.fields[EF.not]&&!r.fields['เวลานอตตรวจผ่าน']&&Date.now()-body.receivedAt<900000)throw Error('waiting for review event');
     }
     continue;
    }
    const x=await eFresh(owner.env,{kind:approvalKindForTable,table,r:{record_id:action.record_id}});
    // The verified table event is independent of chat delivery.
    if(x.audit&&pendingTableApproval(x,recipients)&&x.audit.not.at<=at&&x.audit.accounting?.at<=at&&await externalStage(x)==='may')
     await approveExternal(owner,x,recipients,{actor,at,source:'lark_table',eventId:body.header.event_id});
    continue;
   }
  }
  if(role!=='not'||!field)continue;
  const before=action.before_value?.find(v=>v.field_id===field),after=action.after_value?.find(v=>v.field_id===field);
  if(!tableChecked(after?.field_value)||tableChecked(before?.field_value))continue;
  if(table===SUMMARY){
   internal??=await snapshot(owner.env);
   const x=internal.find(item=>item.r.record_id===action.record_id);
   if(!x?.j)continue;
   const r=(await api(owner.env,recordsPath(SUMMARY)+'/'+action.record_id)).record;
   const f=r.fields,hash=await fingerprint(r,x.j);
   const pending={...r,fields:{...f,Approve:false,[EF.not]:false}};
   if(f[EF.not]!==true||await checkedStage(pending,x.j)!=='not'||
      !f[DELIVERY_AT]||at<Number(f[DELIVERY_AT])||at<Number(f['เวลาบัญชีตรวจผ่าน'])||
      at<Number(f['เวลาขอส่งให้นอตซ้ำ']||0))continue;
   if(f['ข้อมูลที่นอตตรวจผ่าน']===hash&&f['เวลานอตตรวจผ่าน']&&f['ผู้ตรวจสอบก่อนอนุมัติ'])continue;
   await api(owner.env,recordsPath(SUMMARY)+'/'+action.record_id,'PUT',{fields:{
    'ผู้ตรวจสอบก่อนอนุมัติ':'นอต (NOT)','เวลานอตตรวจผ่าน':at,'ข้อมูลที่นอตตรวจผ่าน':hash}});
   continue;
  }
  const kind=table===EXTERNAL_TABLES.dealpay.table?'dealpay':'partner';
  const x=await eFresh(owner.env,{kind,table,r:{record_id:action.record_id}});
  if(kind==='dealpay'&&(x.r.fields[EF.may]||x.r.fields[EF.request]||x.r.fields['หลักฐานการโอน']?.length||x.audit?.may||x.audit?.paid||x.audit?.not||!x.audit?.delivery?.not?.at||at<x.audit.delivery.not.at))continue;
  if(x.r.fields[EF[role]]!==true||await externalStage(x)!==role)continue;
  // Bind the table decision to the current accounting submission.
  if(at<x.audit.accounting.at)continue;
  await eStateWrite(owner.env,x,{...x.audit,stage:'may',not:{actor,at,source:'lark_table',eventId:body.header.event_id}});
  notifyMay=true;
 }
 if(notifyMay)await deliverReviewRoute(owner,await externalSnapshot(owner.env),recipients,'may',4,{may:0});
}
export async function externalCallback(owner,b){
 if(owner.env.FINANCE_ENABLED!=='true'||!verifiedCallback(owner.env,b))throw Error('Unauthorized callback');
 const v=b.event?.action?.value||{},actor=b.event?.operator?.open_id,key=await owner.ctx.storage.get('external:nonce:'+v.nonce),saved=key&&await owner.ctx.storage.get(key);
 if(!saved||saved.retired||saved.recipient!==actor||!['not','may'].includes(saved.stage)||!['accept','accept-all','return'].includes(v.action)||Date.now()-saved.created>7*86400000)return {ignored:true};
 const recipients=await people(owner.env);if(actor!==recipients[saved.delegate?'not':saved.stage])return {ignored:true};
 const all=await externalSnapshot(owner.env),results=[];saved.errors=saved.errors||{};
 for(const sig of saved.signatures.filter(s=>v.action==='accept-all'||v.id===s.id)){
  try{
   const original=all.find(x=>x.id===sig.id);if(!original)throw Error('ไม่พบรายการ');const x=await eFresh(owner.env,original);const stage=await externalStage(x);
   if(x.audit?.epoch!==sig.epoch||await externalFingerprint(x)!==sig.fingerprint)throw Error('ข้อมูลเปลี่ยน ให้บัญชีตรวจใหม่');
   if(saved.recovery&&stage==='may'&&!pendingTableApproval(x,recipients))throw Error('สถานะการติ๊กเปลี่ยนแล้ว ตรวจตารางอีกครั้ง');
   if(saved.delegate&&(!permitsDelegate(x)||saved.stage!=='may'))throw Error('สิทธิ์อนุมัติแทนไม่ตรงรายการ');
   if(stage!==saved.stage){results.push({id:x.id,already:true});continue;}
   const a={...x.audit};if(v.action==='return'){a.stage='returned';a.returned={actor,at:Date.now(),from:saved.stage};delete a.not;delete a.may;}
   else if(saved.stage==='not'){a.not={actor,at:Date.now()};a.stage='may';}
   else await approveExternal(owner,x,recipients,{actor,at:Date.now(),source:'lark_chat'});
   if(v.action==='return'||saved.stage==='not')await eStateWrite(owner.env,x,a);
   Object.assign(original,x);delete saved.errors[x.id];results.push({id:x.id,ok:true});
  }catch(e){saved.errors[sig.id]=String(e.message||e);results.push({id:sig.id,ok:false,error:saved.errors[sig.id]});}
 }
 await owner.ctx.storage.put(key,saved);try{await ePatch(owner,key,saved,(await eRender(saved,all)).card);}catch(e){console.log('EXTERNAL_DECISION_CARD_PATCH_RETRY',e.message);}
 // Retry is an explicit new click on remaining items. Successful rows have advanced and cannot be approved twice.
 console.log('EXTERNAL_FINANCE_DECISION',JSON.stringify(results));return {ok:results.every(r=>r.ok||r.already),results};
}
export async function externalPortalAuth(owner,token){
 const key=await owner.ctx.storage.get('external:nonce:'+token),saved=key&&await owner.ctx.storage.get(key);
 if(!saved||saved.retired||saved.stage!=='transfer'||Date.now()-saved.created>7*86400000||saved.recipient!==(await people(owner.env)).not)throw Error('ลิงก์หมดอายุ เปิดการ์ดรอโอนล่าสุด');return saved;
}
const ePortalRow=(x,saved,env)=>({id:x.id,doc:EXTERNAL_TABLES[x.kind].label+' • '+(textOf(x.r.fields[ED.number])||x.doc),company:x.company.name,company_id:x.company.id,name:x.name,bank:x.bank,account:x.account,paymentInstructions:x.paymentInstructions,amount:x.amount,currency:x.currency,bills:1,summary:expenseSummary([x.detail],x.note),pdf:eDocumentUrl(x,saved.nonce,'approved',env),hasSlip:!!x.r.fields['หลักฐานการโอน']?.length});
export function externalSlipFits(o,x){return slipFits(o,{...x,company_id:x.company.id});}
export async function externalPortalAction(owner,b,session){
 const saved=session||await externalPortalAuth(owner,b.token),{ctx,env}=owner;
 if(saved.stage!=='transfer')throw Error('รายการทดสอบไม่รับสลิปจริง');
 if(b.op==='rows'){const rows=[];for(const x of await externalSnapshot(env))if(await externalStage(x)==='transfer')rows.push(ePortalRow(x,saved,env));return {ok:true,test:false,rows};}
 if(b.op==='prepare'){
  if(!['image/jpeg','image/png','image/webp'].includes(b.mime)||typeof b.image!=='string'||b.image.length>9*1024*1024)throw Error('รูปไม่ถูกต้องหรือใหญ่เกิน 6 MB');
  const hash=await digest(b.image);if(await ctx.storage.get('paidHash:'+hash))throw Error('สลิปนี้เคยใช้แล้ว');
  const o=await matchOCR(env,b.image,b.mime),ref=String(o.ref||'').replace(/\s/g,'');if(!ref||/^(null|none)$/i.test(ref))throw Error('อ่านเลขอ้างอิงไม่ได้');
  const refKey='paidRef:'+await digest(ref);if(await ctx.storage.get(refKey))throw Error('เลขอ้างอิงนี้เคยใช้แล้ว');
  const bytes=Uint8Array.from(atob(b.image),c=>c.charCodeAt(0)),file=await uploadBytesToBitable(env,bytes.buffer,b.filename||'transfer.jpg');
  const draft={id:crypto.randomUUID(),hash,refKey,ref,ocr:o,file,owner:saved.recipient,at:Date.now()};await ctx.storage.put('external:draft:'+draft.id,draft);return {ok:true,draft};
 }
 if(b.op==='commit'){
  if(!Array.isArray(b.pairs)||b.pairs.length<1||b.pairs.length>50)throw Error('เลือก 1–50 รายการ');const results=[],used=new Set();
  for(const p of b.pairs){try{
   const d=await ctx.storage.get('external:draft:'+p.draft);if(!d||d.owner!==saved.recipient||Date.now()-d.at>2*3600000)throw Error('สลิปหมดอายุ');
   if(!d.ref&&!Array.isArray(p.manual))throw Error('กรอกเลขที่รายการจากธนาคารก่อนยืนยัน');
   const done=await ctx.storage.get('paidHash:'+d.hash);if(done){if(done.id===p.id){results.push({id:p.id,ok:true,already:true});continue;}throw Error('สลิปนี้ใช้กับรายการอื่นแล้ว');}
   if(used.has(p.id))throw Error('เลือกรายการซ้ำ');used.add(p.id);const prior=await ctx.storage.get(d.refKey);if(prior&&prior.id!==p.id)throw Error('เลขอ้างอิงใช้แล้ว');
   const [kind,rid]=String(p.id).split(':');if(!EXTERNAL_TABLES[kind]||!/^rec[a-zA-Z0-9]+$/.test(rid))throw Error('รายการไม่ถูกต้อง');
   let x=await eFresh(env,{kind,table:EXTERNAL_TABLES[kind].table,r:{record_id:rid}});if(await externalStage(x)!=='transfer'||x.company.id!==p.company||!(p.manual?confirmsTarget(p,{...x,company_id:x.company.id}):externalSlipFits(d.ocr,x)))throw Error('บริษัท ยอด บัญชี หรือผลอนุมัติไม่ตรง');
   const old=x.r.fields['หลักฐานการโอน']||[];if(old.length&&!old.some(f=>f.file_token===d.file))throw Error('มีหลักฐานอื่นอยู่แล้ว ตรวจใน Lark ก่อน');
   const reservation={manual:p.manual?{by:saved.recipient,target:p.manual}:null,id:p.id,at:Date.now(),file:d.file};await ctx.storage.put(d.refKey,reservation);
   await eWrite(env,x,{'หลักฐานการโอน':[{file_token:d.file}],'เวลาที่แมต':Date.now()});
   x=await eFresh(env,x);if(await externalStage(x)!=='transfer'||x.company.id!==p.company||!(p.manual?confirmsTarget(p,{...x,company_id:x.company.id}):externalSlipFits(d.ocr,x)))throw Error('ข้อมูลเปลี่ยนหลังแนบสลิป ยังไม่ปิดรายการ');
   const a={...x.audit,paid:{manual:reservation.manual,at:Date.now(),ref:d.ref,file:d.file,actor:saved.recipient}};
   await eWrite(env,x,{'รายการสำเร็จ':true,[EF.status]:eStatus.closed,[EF.audit]:JSON.stringify(a)});await ctx.storage.put('paidHash:'+d.hash,reservation);results.push({id:p.id,ok:true});
  }catch(e){results.push({id:p.id,ok:false,error:e.message});}}
  return {ok:true,results};
 }
 throw Error('คำสั่งไม่ถูกต้อง');
}
export function externalTransferPage(token){return transferPage(token).replace("renderQueue();renderSlips();}catch(e){$('notice')","renderQueue();renderSlips();if(j.check)$('notice').textContent+=' '+j.check;}catch(e){$('notice')").replaceAll('/?act=transfer-api','/?act=external-transfer-api');}

// Both existing transfer links lead to the same queue. TEST sessions remain isolated.
export async function unifiedPortalAuth(owner,token){
 const store=owner.ctx.storage;
 if(await store.get('external:nonce:'+token))return externalPortalAuth(owner,token);
 const saved=await portalAuth(owner,token);
 if(saved.retired&&saved.mergedInto){const current=await store.get(saved.mergedInto);if(!current||current.recipient!==saved.recipient)throw Error('ลิงก์หมดอายุ');return externalPortalAuth(owner,current.nonce);}
 if(saved.retired)throw Error('ลิงก์หมดอายุ เปิดการ์ดล่าสุด');
 return saved;
}
export async function unifiedPortalAction(owner,b){
 const saved=await unifiedPortalAuth(owner,b.token);
 if(saved.stage==='test')return portalAction(owner,b,saved);
 if(['resume','reread','reference','discard'].includes(b.op))return portalAction(owner,b,saved);
 if(b.op==='rows'){
  const [internal,external]=await Promise.all([groupedInternalTransfers(owner),externalPortalAction(owner,{...b,op:'rows'},saved)]);
  const rows=[...internal.map(({source,members,...x})=>({...x,doc:'เบิกภายใน • '+x.doc,originalPdf:members?undefined:x.pdf,pdf:eDocumentUrl({id:'internal:'+x.id},saved.nonce,'approved',owner.env)})),...external.rows.map(x=>({...x,kind:x.id.split(':')[0]}))];
  rows.sort((a,b)=>a.company_id.localeCompare(b.company_id)||a.kind.localeCompare(b.kind)||a.id.localeCompare(b.id));
  const check=[];
  for(const {r,j} of await snapshot(owner.env)){
   const f=r.fields;if(!j||!f.Approve||!["2b3637a2a59e0e906a9acfafb6f0b2364d6d5045d44edd1c51ba53dc4c00e03f","4339b99aae8d5e429a208cffe915b969d81ae9d1ebb62e25692acca4c63bb069","94d5c94218be5de5f2852b2fef0a59c430332e82d2e2bc3c5dc096de5357827e","d42334777cb0cfe0f7d1602d3a2303db3b938838080f5d0aa75c927050034f6c","a22edb368d5a047c370bcba650374316c523e145dd9eace50be9d4f18efad073","cef62418a789f25814a5c68c26d3f1bc6913ec3bb250bbb477268082f84d12ea","5acb2da483ad7a18a3d1003a37622837cdd4bcbc2f06fd786bbe19514263ed62","0de1beeb062fe3c756df741788e6ebab66422b367e02da8877da28cc6b4fc4cb"].includes(await digest([j.docNo,Math.round(Number(f['ยอดรวม'])*100),j.items?.length])))continue;
   const d=await owner.ctx.storage.get('internal:table-approval:'+r.record_id);
   check.push([j.docNo.slice(-4),await checkedStage({...r,fields:{...f,Approve:false}},j),await checkedStage({...r,fields:{...f,Approve:false,[EF.not]:false}},j),!!d,!!f[EF.not],!!f['ขอแก้ไข'],!!j.approvedPdf,!!f['หลักฐานการโอน']?.length,!!textOf(f['ข้อมูลที่นอตตรวจผ่าน']),...[DELIVERY_AT,'เวลาบัญชีตรวจผ่าน','เวลาขอส่งให้นอตซ้ำ','เวลานอตตรวจผ่าน'].map(k=>Number(f[k]||0))].join('/'));
  }
  return {ok:true,test:false,rows,check:Date.now()+' '+check.join(' ')};
 }
 if(b.op==='prepare'){
  const result=await portalAction(owner,b,saved);
  await owner.ctx.storage.put('external:draft:'+result.draft.id,result.draft);
  return result;
 }
 if(b.op==='commit'){
  if(!Array.isArray(b.pairs)||b.pairs.length<1||b.pairs.length>50)throw Error('เลือก 1–50 รายการ');
  if(new Set(b.pairs.map(p=>p.id)).size!==b.pairs.length)throw Error('เลือกรายการซ้ำ');
  const results=[];
  for(const p of b.pairs){
   // Support slips prepared on either page before the two queues were combined.
   const draft=await owner.ctx.storage.get('draft:'+p.draft)||await owner.ctx.storage.get('external:draft:'+p.draft);
   if(draft&&draft.owner===saved.recipient&&Date.now()-draft.at<2*3600000){await owner.ctx.storage.put('draft:'+p.draft,draft);await owner.ctx.storage.put('external:draft:'+p.draft,draft);}
   const action=/^(partner|dealpay):/.test(String(p.id))?externalPortalAction:portalAction;
   const result=await action(owner,{...b,pairs:[p]},saved);results.push(...result.results);
  }
  return {ok:true,results};
 }
 throw Error('คำสั่งไม่ถูกต้อง');
}
export async function unifiedDocumentAccess(owner,b){
 if(String(b.id).startsWith('internal:')){
  const saved=await unifiedPortalAuth(owner,b.k);if(saved.stage!=='transfer'||b.stage!=='approved')throw Error('ไม่มีสิทธิ์');
  return internalTransferDocument(owner,String(b.id).slice('internal:'.length));
 }
 if(await owner.ctx.storage.get('external:nonce:'+b.k))return externalDocumentAccess(owner,b);
 const saved=await unifiedPortalAuth(owner,b.k);if(saved.stage!=='transfer')throw Error('ไม่มีสิทธิ์');
 return externalDocumentAccess(owner,b,saved);
}

export async function externalDocumentAccess(owner,b,session){
 const key=await owner.ctx.storage.get('external:nonce:'+b.k),saved=session||(key&&await owner.ctx.storage.get(key));
 if(!saved||saved.retired||Date.now()-saved.created>7*86400000||!['not','may','transfer'].includes(saved.stage))throw Error('ลิงก์หมดอายุ');
 const recipients=await people(owner.env);if(saved.recipient!==recipients[saved.stage==='may'&&!saved.delegate?'may':'not'])throw Error('ไม่มีสิทธิ์');
 const [kind,rid]=String(b.id||'').split(':');if(!EXTERNAL_TABLES[kind]||!/^rec[a-zA-Z0-9]+$/.test(rid))throw Error('รายการไม่ถูกต้อง');
 const x=await eFresh(owner.env,{kind,table:EXTERNAL_TABLES[kind].table,r:{record_id:rid}}),hash=await externalFingerprint(x);
 return readExternalDocument(owner,saved,x,b.stage,hash);
}
