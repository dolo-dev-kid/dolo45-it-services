// Legendary Legacy auth — sign-in + email verification (AUTH-SPEC.md)
// Sender: Legendary Legacy <robinsonwesley206@gmail.com> via Gmail SMTP.
// Reply-to + forwarding destination: legendarylegacy465@gmail.com
// (forwarding robinsonwesley206 -> legendarylegacy465 is a Gmail
// account setting Wesley enables; see AUTH-SPEC.md §7).
// Env: GMAIL_APP_PASSWORD (required to actually send), JWT_SECRET,
// MONGODB_URI (optional; in-memory fallback for demo/dev only),
// APP_URL, MAIL_FROM, GMAIL_SMTP_USER.
// No secrets in code. If GMAIL_APP_PASSWORD is missing, mail is skipped
// with a clear log line and the site stays up.
const crypto = require('crypto');
const { recordEvent, cleanRef } = require('./admin.js');
const APP_NAME = 'Dolo45 IT Services';
const DB_NAME = 'dolo45_it_services';
const DEFAULT_APP_URL = 'https://dolo45-it-services-f6lr.onrender.com';
const sentMail = []; // populated only when MAIL_TRANSPORT=mock (tests)
const memUsers = new Map();
let usersCol = null, mongoTried = false, lastTry = 0;
const hits = new Map();
function sha(s){return crypto.createHash('sha256').update(String(s)).digest('hex');}
function hashPw(pw){const salt=crypto.randomBytes(16).toString('hex');const h=crypto.scryptSync(pw,salt,64,{N:16384,r:8,p:1}).toString('hex');return `scrypt$16384$${salt}$${h}`;}
function checkPw(pw,stored){try{const[,n,salt,h]=String(stored).split('$');const calc=crypto.scryptSync(pw,salt,64,{N:+n,r:8,p:1});return crypto.timingSafeEqual(calc,Buffer.from(h,'hex'));}catch{return false;}}
function jwtSecret(){return process.env.JWT_SECRET||crypto.createHash('sha256').update('dev-only-'+APP_NAME).digest('hex');}
function b64u(b){return Buffer.from(b).toString('base64url');}
function signJwt(u){const now=Math.floor(Date.now()/1000);const head=b64u(JSON.stringify({alg:'HS256',typ:'JWT'}));const body=b64u(JSON.stringify({sub:u._id,email:u.email,role:u.role||'customer',sv:u.sessionVersion||0,iat:now,exp:now+7*86400}));const sig=crypto.createHmac('sha256',jwtSecret()).update(head+'.'+body).digest('base64url');return `${head}.${body}.${sig}`;}
function verifyJwt(t){try{const[a,b,s]=String(t).split('.');const exp=crypto.createHmac('sha256',jwtSecret()).update(a+'.'+b).digest('base64url');if(!crypto.timingSafeEqual(Buffer.from(s),Buffer.from(exp)))return null;const p=JSON.parse(Buffer.from(b,'base64url').toString());if(p.exp<Math.floor(Date.now()/1000))return null;return p;}catch{return null;}}
async function col(){
  if(usersCol)return usersCol;
  if(!process.env.MONGODB_URI)return null;
  // Retry until the first successful connect (at most once every 15s) so a
  // transient failure at cold start does not latch in-memory mode forever.
  if(mongoTried&&Date.now()-lastTry<15000)return null;
  mongoTried=true;lastTry=Date.now();
  try{const{MongoClient}=require('mongodb');const c=new MongoClient(process.env.MONGODB_URI,{serverSelectionTimeoutMS:8000});await c.connect();await c.db(DB_NAME).command({ping:1});usersCol=c.db(DB_NAME).collection('users');await usersCol.createIndex({email:1},{unique:true}).catch(()=>{});console.log('[auth] Mongo users connected ('+DB_NAME+')');return usersCol;}
  catch(e){console.log('[auth] Mongo connect FAILED, using in-memory users until the next retry:',String(e.message||e).slice(0,200));return null;}
}
async function findUser(q){const c=await col();if(c)return c.findOne(q);for(const u of memUsers.values()){if(Object.entries(q).every(([k,v])=>u[k]===v))return u;}return null;}
async function saveUser(u){u.updatedAt=new Date();const c=await col();if(c){await c.updateOne({_id:u._id},{$set:u},{upsert:true});}else memUsers.set(u.email,u);return u;}
// Personal share code: the member's username as a referral code (sanitized
// like every ref), or a stable code derived from the account id when the
// account has no username. Their share link is /?ref=<shareCode> and all
// activity through it attributes to them in the admin analytics.
function shareCodeFor(u){if(u.username)return cleanRef(u.username);const raw=String(u._id||'').replace(/[^A-Za-z0-9]/g,'').toUpperCase();return raw?('U'+raw.slice(0,8)):'USER';}
function publicUser(u){const internal=String(u.email||'').endsWith('@users.dolo45-it-services.local');return{id:u._id,name:u.name,username:u.username||null,email:internal?null:u.email,role:u.role||'customer',emailVerified:!!u.emailVerified,shareCode:shareCodeFor(u)};}
function mailConfigured(){return !!(process.env.GMAIL_APP_PASSWORD||process.env.MAIL_TRANSPORT==='mock');}
async function sendMail(to,subject,text){
  if(process.env.MAIL_TRANSPORT==='mock'){sentMail.push({to,subject,text});return{ok:true,mock:true};}
  if(!process.env.GMAIL_APP_PASSWORD){console.log('[auth] MAIL NOT CONFIGURED: set GMAIL_APP_PASSWORD in Render env to send verification email from robinsonwesley206@gmail.com. Skipped mail to',to);return{ok:false,reason:'mail-not-configured'};}
  try{const nodemailer=require('nodemailer');const tr=nodemailer.createTransport({host:'smtp.gmail.com',port:587,secure:false,auth:{user:process.env.GMAIL_SMTP_USER||'robinsonwesley206@gmail.com',pass:process.env.GMAIL_APP_PASSWORD}});await tr.sendMail({from:process.env.MAIL_FROM||'Legendary Legacy <robinsonwesley206@gmail.com>',replyTo:process.env.MAIL_REPLY_TO||'legendarylegacy465@gmail.com',to,subject,text});return{ok:true};}
  catch(e){console.log('[auth] mail send failed:',String(e.message||e).slice(0,200));return{ok:false};}
}
function appUrl(req){return (process.env.APP_URL||DEFAULT_APP_URL||('https://'+(req.headers.host||'localhost'))).replace(/\/$/,'');}
async function sendVerify(req,u){
  const token=crypto.randomBytes(32).toString('base64url');
  const code=String(crypto.randomInt(0,1000000)).padStart(6,'0');
  u.verifyTokenHash=sha(token);u.verifyCodeHash=sha(code);u.verifyExpiresAt=new Date(Date.now()+86400000);u.verifySentAt=new Date();u.verifyAttempts=0;u.verifySendsToday=(u.verifySendsToday||0)+1;
  await saveUser(u);
  const link=`${appUrl(req)}/verify-email?token=${token}`;
  return sendMail(u.email,`Verify your email — ${APP_NAME} | Legendary Legacy`,`Hi ${u.name||'there'},\n\nVerify your ${APP_NAME} account:\n${link}\n\nOr enter this 6-digit code: ${code}\nLink and code expire in 24 hours. If you didn't create this account, ignore this email. We will never ask for your password or payment by email.\n\nLegendary Legacy • RNO • FSO — Fly Shit Only, Pittsburgh`);
}
function rate(key,limit,windowMs){const now=Date.now();const arr=(hits.get(key)||[]).filter(t=>now-t<windowMs);arr.push(now);hits.set(key,arr);return arr.length<=limit;}
function send(res,code,obj,headers){const body=JSON.stringify(obj);res.writeHead(code,{'Content-Type':'application/json',...(headers||{})});res.end(body);}
function cookie(req){const m=String(req.headers.cookie||'').match(/(?:^|;\s*)ll_session=([^;]+)/);const auth=String(req.headers.authorization||'');return m?decodeURIComponent(m[1]):(auth.startsWith('Bearer ')?auth.slice(7):null);}
async function currentUser(req){const p=verifyJwt(cookie(req));if(!p)return null;const u=await findUser({_id:p.sub});if(!u||(u.sessionVersion||0)!==p.sv)return null;return u;}
function sessionHeaders(req,u){const secure=String(req.headers['x-forwarded-proto']||'').includes('https')||process.env.NODE_ENV==='production';return{'Set-Cookie':`ll_session=${encodeURIComponent(signJwt(u))}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${7*86400}${secure?'; Secure':''}`};}
const norm=e=>String(e||'').trim().toLowerCase();
const emailOk=e=>/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);

// Returns true if the request was an auth route and was handled.
async function handleAuth(req,res,pathname,query,body){
  if(pathname==='/verify-email'&&req.method==='GET'){
    const u=await findUser({verifyTokenHash:sha(query.get('token')||'')});
    const ok=u&&u.verifyExpiresAt&&new Date(u.verifyExpiresAt)>new Date();
    if(ok){u.emailVerified=true;u.emailVerifiedAt=new Date();u.verifyTokenHash=null;u.verifyCodeHash=null;u.verifyExpiresAt=null;await saveUser(u);}
    res.writeHead(ok?200:400,{'Content-Type':'text/html; charset=utf-8'});
    res.end(`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><body style="font-family:system-ui;background:#0a0a0a;color:#f5eeda;text-align:center;padding:60px 20px"><h1>${ok?'👑 Email verified!':'Link expired or invalid'}</h1><p>${ok?'Welcome to '+APP_NAME+'. You can sign in now.':'Request a new verification email from the sign-in section.'}</p><p><a style="color:#e8c547" href="/">Back to ${APP_NAME}</a></p></body>`);
    return true;
  }
  if(!pathname.startsWith('/api/auth/'))return false;
  const ip=String(req.headers['x-forwarded-for']||req.socket?.remoteAddress||'ip').split(',')[0];
  const b=body||{};
  try{
    if(pathname==='/api/auth/status'&&req.method==='GET')return send(res,200,{ok:true,app:APP_NAME,mailConfigured:mailConfigured(),storage:process.env.MONGODB_URI?'mongo':'memory'}),true;
    if(pathname==='/api/auth/register'&&req.method==='POST'){
      if(!rate('reg:'+ip,5,3600000))return send(res,429,{ok:false,error:'Too many attempts. Try again later.'}),true;
      const name=String(b.name||'').trim().slice(0,80);
      const username=String(b.username||'').trim().slice(0,30),usernameLower=username.toLowerCase();
      let email=norm(b.email);
      const pw=String(b.password||'');
      const mailOn=mailConfigured();
      if(pw.length<8)return send(res,400,{ok:false,error:'Password must be 8+ characters.'}),true;
      if(username&&!/^[A-Za-z0-9_.-]{3,30}$/.test(username))return send(res,400,{ok:false,error:'Username must be 3-30 characters: letters, numbers, dots, dashes or underscores.'}),true;
      if(email&&!emailOk(email))return send(res,400,{ok:false,error:'That email does not look right.'}),true;
      if(mailOn&&!email)return send(res,400,{ok:false,error:'An email is required to create an account.'}),true;
      if(!mailOn&&!email&&!username)return send(res,400,{ok:false,error:'Pick a username (or add an email) to create your free account.'}),true;
      if(!name&&!username)return send(res,400,{ok:false,error:'Please enter your name or a username.'}),true;
      if(usernameLower){const taken=await findUser({usernameLower});if(taken)return send(res,409,{ok:false,error:'That username is taken — pick another one.'}),true;}
      // Username-only accounts (possible while email sending is off) get an
      // internal placeholder address so the existing email-keyed storage
      // keeps working; it is never shown to anyone or mailed.
      const internal=!email;
      if(internal)email=usernameLower+'@users.dolo45-it-services.local';
      let u=await findUser({email});
      if(u&&u.emailVerified)return send(res,409,{ok:false,error:'Account already exists, sign in.'}),true;
      const isNew=!u;
      if(!u){u={_id:crypto.randomUUID(),name:name||username,username:username||null,usernameLower:usernameLower||null,email,passwordHash:hashPw(pw),role:'customer',emailVerified:false,emailVerifiedAt:null,sessionVersion:0,verifySendsToday:0,ref:cleanRef(b.ref),createdAt:new Date()};}
      else{u.name=name||u.name;if(username&&!u.username){u.username=username;u.usernameLower=usernameLower;}}
      await saveUser(u);
      if(mailOn&&!internal){if(isNew){try{await recordEvent({type:'signup',ref:u.ref,account:u.username||u.email});}catch(e){}}await sendVerify(req,u);return send(res,200,{ok:true,message:'Check your email to verify your account.',mailConfigured:true}),true;}
      // Email sending is not configured, so a verification email could never
      // arrive: activate the account immediately instead (the same rule the
      // Legendary Legacy merch store uses). Signing up is free.
      u.emailVerified=true;u.emailVerifiedAt=new Date();await saveUser(u);
      if(isNew){try{await recordEvent({type:'signup',ref:u.ref,account:u.username||u.email});}catch(e){}}
      return send(res,200,{ok:true,message:'Account created — signing up is free, and you are signed in. You only pay for services rendered.',mailConfigured:mailOn,active:true},sessionHeaders(req,u)),true;
    }
    if(pathname==='/api/auth/verify-code'&&req.method==='POST'){
      const email=norm(b.email),code=String(b.code||'').trim();
      const u=await findUser({email});
      if(!u||u.emailVerified||!u.verifyCodeHash||new Date(u.verifyExpiresAt)<=new Date())return send(res,400,{ok:false,error:'Code expired or invalid. Request a new one.'}),true;
      if(sha(code)!==u.verifyCodeHash){u.verifyAttempts=(u.verifyAttempts||0)+1;if(u.verifyAttempts>=5){u.verifyCodeHash=null;u.verifyTokenHash=null;}await saveUser(u);return send(res,400,{ok:false,error:'Code expired or invalid. Request a new one.'}),true;}
      u.emailVerified=true;u.emailVerifiedAt=new Date();u.verifyTokenHash=null;u.verifyCodeHash=null;u.verifyExpiresAt=null;await saveUser(u);
      return send(res,200,{ok:true,message:'Email verified. You can sign in now.'}),true;
    }
    if(pathname==='/api/auth/resend-verification'&&req.method==='POST'){
      const generic={ok:true,message:'If that account needs verification, a new email is on its way.'};
      if(!rate('resend:'+ip,10,86400000))return send(res,200,generic),true;
      const u=await findUser({email:norm(b.email)});
      if(u&&!u.emailVerified&&(!u.verifySentAt||Date.now()-new Date(u.verifySentAt)>60000))await sendVerify(req,u);
      return send(res,200,generic),true;
    }
    if(pathname==='/api/auth/login'&&req.method==='POST'){
      if(!rate('login:'+ip,10,900000))return send(res,429,{ok:false,error:'Too many attempts. Try again later.'}),true;
      const id=String(b.identifier||b.username||b.email||'').trim();
      let u=null;
      if(id.includes('@'))u=await findUser({email:norm(id)});
      else if(id)u=(await findUser({usernameLower:id.toLowerCase()}))||await findUser({email:norm(id)});
      if(!u||!checkPw(String(b.password||''),u.passwordHash))return send(res,401,{ok:false,error:'Username or password is incorrect.'}),true;
      if(!u.emailVerified)return send(res,403,{ok:false,code:'EMAIL_NOT_VERIFIED',error:'Verify your email first. Check your inbox or resend below.'}),true;
      u.lastLoginAt=new Date();await saveUser(u);
      return send(res,200,{ok:true,user:publicUser(u)},sessionHeaders(req,u)),true;
    }
    if(pathname==='/api/auth/logout'&&req.method==='POST')return send(res,200,{ok:true},{'Set-Cookie':'ll_session=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0'}),true;
    if(pathname==='/api/auth/forgot-password'&&req.method==='POST'){
      const generic={ok:true,message:'If that account exists, a reset email is on its way.'};
      if(!rate('forgot:'+ip,10,86400000))return send(res,200,generic),true;
      const u=await findUser({email:norm(b.email)});
      if(u){const token=crypto.randomBytes(32).toString('base64url');u.resetTokenHash=sha(token);u.resetExpiresAt=new Date(Date.now()+3600000);await saveUser(u);
        await sendMail(u.email,`Reset your password — ${APP_NAME} | Legendary Legacy`,`Hi ${u.name||'there'},\n\nReset your ${APP_NAME} password (expires in 1 hour):\n${appUrl(req)}/?reset=${token}\n\nIf you didn't ask for this, ignore this email. We will never ask for your password or payment by email.\n\nLegendary Legacy • RNO • FSO — Fly Shit Only, Pittsburgh`);}
      return send(res,200,generic),true;
    }
    if(pathname==='/api/auth/reset-password'&&req.method==='POST'){
      const pw=String(b.newPassword||'');
      if(pw.length<8)return send(res,400,{ok:false,error:'Password must be 8+ characters.'}),true;
      const u=await findUser({resetTokenHash:sha(b.token||'')});
      if(!u||!u.resetExpiresAt||new Date(u.resetExpiresAt)<=new Date())return send(res,400,{ok:false,error:'Reset link expired or invalid.'}),true;
      u.passwordHash=hashPw(pw);u.resetTokenHash=null;u.resetExpiresAt=null;u.emailVerified=true;u.emailVerifiedAt=u.emailVerifiedAt||new Date();u.sessionVersion=(u.sessionVersion||0)+1;await saveUser(u);
      await sendMail(u.email,`Your password was changed — ${APP_NAME} | Legendary Legacy`,`Hi ${u.name||'there'}, your ${APP_NAME} password was just changed. If this wasn't you, contact Legendary Legacy right away.`);
      return send(res,200,{ok:true,message:'Password reset. Sign in with your new password.'}),true;
    }
    if(pathname==='/api/auth/me'&&req.method==='GET'){const u=await currentUser(req);return send(res,u?200:401,u?{ok:true,user:publicUser(u)}:{ok:false,error:'Not signed in.'}),true;}
    if(pathname==='/api/auth/me'&&req.method==='PATCH'){const u=await currentUser(req);if(!u)return send(res,401,{ok:false,error:'Not signed in.'}),true;if(b.name)u.name=String(b.name).trim().slice(0,80);await saveUser(u);return send(res,200,{ok:true,user:publicUser(u)}),true;}
    if(pathname==='/api/auth/change-password'&&req.method==='POST'){const u=await currentUser(req);if(!u)return send(res,401,{ok:false,error:'Not signed in.'}),true;if(!checkPw(String(b.currentPassword||''),u.passwordHash))return send(res,401,{ok:false,error:'Email or password is incorrect.'}),true;if(String(b.newPassword||'').length<8)return send(res,400,{ok:false,error:'Password must be 8+ characters.'}),true;u.passwordHash=hashPw(String(b.newPassword));u.sessionVersion=(u.sessionVersion||0)+1;await saveUser(u);return send(res,200,{ok:true,message:'Password changed. Sign in again.'},{'Set-Cookie':'ll_session=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0'}),true;}
    return send(res,404,{ok:false,error:'Not found.'}),true;
  }catch(e){console.log('[auth] error',String(e.message||e).slice(0,200));return send(res,500,{ok:false,error:'Something went wrong. Try again.'}),true;}
}
module.exports={handleAuth,mailConfigured,currentUser,_sentMail:sentMail,_memUsers:memUsers};
