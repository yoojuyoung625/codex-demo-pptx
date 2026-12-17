// GitHub에서 keywords와 threshold(0, 5, 10, 20, 30, 50)를 수정하세요.
const newsSettings={keywords:[['nonbrand','자동차보험'],['brand','삼성화재']],threshold:5}
const fs=require('node:fs')
const id=process.env.NAVER_NEWS_CLIENT_ID,secret=process.env.NAVER_NEWS_CLIENT_SECRET
function clean(s){return s.replace(/<[^>]*>/g,'').replaceAll('&quot;','"').replaceAll('&amp;','&').replaceAll('&lt;','<').replaceAll('&gt;','>')}
// Reserve at most 20 calls per first attempt. Include a day of overlap at month boundaries.
let remaining=20
async function withinBudget(){
 if(!process.env.GITHUB_ACTIONS)return true
 if(process.env.GITHUB_RUN_ATTEMPT!=='1')return false
 const start=new Date(Date.now()+9*3600000)
 start.setUTCDate(1)
 start.setUTCHours(-33,0,0,0)
 const url=new URL('https://api.github.com/repos/'+process.env.GITHUB_REPOSITORY+'/actions/workflows/daily-collection.yml/runs')
 url.searchParams.set('created','>='+start.toISOString().replace('.000Z','Z'))
 url.searchParams.set('per_page','100')
 const r=await fetch(url,{headers:{Authorization:'Bearer '+process.env.GH_TOKEN},signal:AbortSignal.timeout(15000)})
 if(!r.ok)throw Error('Budget check HTTP '+r.status)
 const {total_count,workflow_runs}=await r.json()
 console.log('Monthly workflow runs including overlap:',total_count)
 return total_count<=50&&workflow_runs.some(run=>String(run.id)===process.env.GITHUB_RUN_ID)
}
async function collect(k){
 const days={},seen=new Set()
 for(let start=1;start<=901&&remaining>0;start+=100){
 remaining--
 const r=await fetch('https://naverapihub.apigw.ntruss.com/search/v1/news?sort=date&display=100&start='+start+'&query='+encodeURIComponent(k),{headers:{'X-NCP-APIGW-API-KEY-ID':id,'X-NCP-APIGW-API-KEY':secret},signal:AbortSignal.timeout(10000)})
 if(!r.ok)throw Error(String(r.status))
 const {items}=await r.json()
 for(const a of items){
 const d=new Date(Date.parse(a.pubDate)+32400000).toISOString().slice(0,10)
 const t=clean(a.title),u=a.originallink||a.link,key=d+t.replace(/\W|_/gu,'')+t.replace(/[^가-힣a-z0-9]/gi,'')
 if(!/^https?:\/\//i.test(u)||seen.has(key))continue
 seen.add(key)
 ;(days[d]??=[]).push({t,u,s:clean(a.description)})
 }
 if(items.length<100)break
 }
 for(const list of Object.values(days))list.sort((a,b)=>Number(b.t.includes(k))-Number(a.t.includes(k)))
 return days
}
async function build(){
 const feed={}
 const allowed=await withinBudget().catch(e=>{console.warn('::warning::'+e.message);return false})
 for(const [,k] of newsSettings.keywords){
 if(!allowed){feed[k]={error:'뉴스 호출 한도 보호 또는 재실행으로 조회 생략'};continue}
 if(!id||!secret){feed[k]={error:'뉴스 API 미설정'};continue}
 try{
 const days=await collect(k)
 console.log("News API OK",k,Object.keys(days).length,"dates")
 for(const d in days)days[d]=days[d].slice(0,20)
 feed[k]={days,oldest:Object.keys(days).sort()[0]}
 }catch(e){console.warn('::warning::News request failed',k,Number(e.message)||"network/format");feed[k]={error:'뉴스 갱신 실패'}}
 }
 const path='public/advertiser.html'
 const panel="<section class=\"panel\" style=\"padding:22px;margin:16px 0;line-height:1.65\">\n<h2 class=\"panel-title\">급등락 날짜별 뉴스</h2>\n<div style=\"font-size:14px;color:#475569\">검색 뉴스 · 매일 배포 시 갱신　|　전주 같은 요일 대비\n<select id=\"newsLimit\" style=\"padding:5px\"><option>5</option><option>10</option><option>20</option><option>30</option><option>50</option><option>0</option></select>% 이상 변동　·　최근 조회 범위 밖은 당일 검색 링크 이용 · 비교값이 없거나 전주가 0인 날 제외</div>\n<div id=\"newsDates\" style=\"display:flex;gap:8px;flex-wrap:wrap;margin:14px 0\"></div>\n<div id=\"newsReport\" style=\"font-size:14px;overflow-wrap:anywhere\"></div>\n</section>"
 const ui='const showNews='+ (function showNews(week){
 const {newsSettings,feed}=JSON.parse(document.getElementById('newsPayload').textContent)
 const bar=$('#newsDates'),box=$('#newsReport'),limit=$('#newsLimit')
 if(!limit.onchange) limit.value=String(newsSettings.threshold)
 limit.onchange=()=>showNews(week)
 bar.replaceChildren();box.replaceChildren()
 if(!week)return
 const events=[]
 for(const [type,k] of newsSettings.keywords){
 const row=w=>buildDailyRows(type,w).find(r=>r.keyword===k)?.values||[]
 const previous=row(shiftDate(week,-7))
 row(week).forEach((v,i)=>{
 const prev=previous[i],pct=(v-prev)*100/prev
 if(Number.isFinite(v)&&Number.isFinite(prev)&&prev>0&&Math.abs(pct)>=Number(limit.value))events.push({k,v,prev,pct,d:shiftDate(week,i)})
 })
 }
 if(!events.length)bar.textContent='조건에 맞는 날짜가 없습니다. 기준을 낮추거나 다른 주를 선택하세요.'
 for(const {k,d,v,prev,pct} of events.sort((a,b)=>Math.abs(b.pct)-Math.abs(a.pct))){
 const btn=document.createElement('button')
 btn.className='btn';btn.style.color=pct>0?'#b53828':'#1758ae'
 btn.textContent=k+' '+d.slice(5)+' '+(pct>0?'+':'')+pct.toFixed(1)+'%'
 bar.append(btn)
 btn.onclick=async()=>{
 for(const item of bar.children)item.style.background=item===btn?'#e0edff':'white'
 box.replaceChildren()
 const out=document.createElement('div');box.append(out)
 function add(tag,str,parent=out){const e=document.createElement(tag);e.textContent=str;parent.append(e);return e}
 function link(t,u,parent){const a=add('a',t,parent);a.href=u;a.target='_blank';a.rel='noopener noreferrer';a.style.color='#1555ad'}
 add('strong',d+' · '+k+'　전주 '+fmt.format(prev)+'건 → '+fmt.format(v)+'건　')
 const day=d.replaceAll('-','.')
 link('당일 네이버 뉴스 검색 ↗','https://search.naver.com/search.naver?where=news&query='+encodeURIComponent(k)+'&pd=3&ds='+day+'&de='+day+'&nso=so:r,p:from'+d.replaceAll('-','')+'to'+d.replaceAll('-','')+',a:all')
 const status=add('div','뉴스 조회 중…')
 const items=feed[k]?.days?.[d]||[],error=feed[k]?.error,oldest=feed[k]?.oldest
 try{
 status.textContent=(error||('최근 검색 결과 최대 1,000건 중 날짜별 최대 20건'+(oldest?' · 가장 이른 날짜 '+oldest:'')))+' | 당일 수집 기사 '+items.length+'건 · 기사와 쿼리 변동의 인과관계는 확인이 필요합니다.'
 if(pct<0){
  const card=add('div','')
  card.style.cssText='background:#f1f6fd;border-radius:12px;padding:14px 18px;margin:12px 0;color:#183659'
  add('strong','하락 배경 추정 · 전주 같은 요일 비교',card)
  const i=getDailyWeekDates(week).indexOf(d)
  function compare(type,pattern,label){
   const before=new Map(buildDailyRows(type,shiftDate(week,-7)).map(r=>[r.keyword,r.values[i]]))
   const changes=[]
   for(const row of buildDailyRows(type,week)){
    const a=before.get(row.keyword),b=row.values[i]
    if(row.keyword!==k&&pattern.test(row.keyword)&&Number.isFinite(a)&&a>0&&Number.isFinite(b))changes.push(100*(b-a)/a)
   }
   const n=changes.length
   if(!n)return null
   changes.sort((a,b)=>a-b)
   const median=(changes[Math.floor(n/2)]+changes[Math.floor((n-1)/2)])/2
   const down=changes.filter(x=>x<0).length
   add('div',label+' '+n+'개 중 '+down+'개 하락 · 중앙값 '+(median>0?'+':'')+median.toFixed(1)+'%',card)
   return n>=3?{median,broad:down/n>=0.6&&median<=-3}:null
  }
  const market=compare('nonbrand',/자동차|자차보험|차보험/,'자동차보험 관련 검색어')
  const brand=k==='삼성화재'?compare('brand',/삼성|애니카/,'삼성 보험상품 관련 검색어'):null
  compare('brand',/현대해상|DB손해|KB손해|메리츠|한화손해|동부화재|롯데손해|AXA/i,'타사 관련 검색어')
  const base=brand||market
  let msg=!base?'비교할 검색어가 부족해 하락 범위를 판단하기 어렵습니다.':
   base.broad?(brand?'삼성 보험상품 검색도 고르게 줄었습니다.':'관련 검색도 함께 줄어 시장 전반의 관심 둔화 가능성이 있습니다.') :
   pct<base.median-3?(brand?'상품 검색보다 회사명 검색이 더 크게 줄어 보험 외 이슈의 영향도 살펴볼 만합니다.':'대표 검색어의 하락폭이 커서 시장 전체의 하락으로 보기는 어렵습니다.'):'관련 검색 흐름만으로 뚜렷한 원인을 구분하기 어렵습니다.'
  if(brand&&market?.broad)msg+=' 자동차보험 관련 검색도 전반적으로 감소했습니다.'
  add('div',msg,card)
  const topics=[
   ['배구',/배구|블루팡스|V.?리그|세트스코어|스파이크/i],
   ['주가·실적',/주가|증시|증권|배당|목표가|코스피|자사주|순이익|실적/],
   ['보험료·제도',/보험료|손해율|금감원|금융위|약관|의무보험|경상환자/],
   ['상품·광고',/다이렉트|특약|할인|광고|캠페인|이벤트|출시/],
   ['사고·보상',/사고|보상|침수|폭설|보험금/]]
  const last=shiftDate(d,-7),past=feed[k]?.days?.[last]||[]
  const groups=list=>topics.map(([name,re])=>({name,hits:list.filter(a=>re.test(a.t+' '+a.s))})).filter(g=>g.hits.length).sort((a,b)=>b.hits.length-a.hits.length)
  const now=groups(items),prior=groups(past)
  for(const [label,groupsForDay] of [['당일',now],['전주',prior]]){
   for(const g of groupsForDay.slice(0,2)){
    const line=add('div',label+' · '+g.name+'　',card)
    link(g.hits[0].t,g.hits[0].u,line)
   }
  }
  const faded=prior.find(g=>g.hits.length>=2&&!now.some(n=>n.name===g.name))
  add('div',faded&&items.length?'전주 '+faded.name+' 보도로 높아진 관심이 잦아든 기저효과일 수 있습니다.':!past.length||!items.length?'두 날짜의 기사 표본이 부족해 뉴스 영향은 판단을 보류합니다.':'보도 주제만으로 검색 감소 원인을 특정하기 어렵습니다.',card)
  add('small','등록된 검색어와 수집 기사 표본 기준 · 시장 전체 통계나 실제 주가 변동을 의미하지 않습니다.',card)
 }
 if(!items.length){add('div','위 당일 검색 링크로 과거 기사까지 확인하세요.');return}
 const words=new Map()
 for(const {t} of items)for(const w of new Set(t.match(/[가-힣]{2,}/g)||[]))if(!w.includes(k)&&!['포토','영상','종합','단독','기자'].includes(w))words.set(w,(words.get(w)||0)+1)
 const top=[...words].filter(x=>x[1]>=2).sort((a,b)=>b[1]-a[1]).slice(0,6)
 if(top.length)add('p','제목에 반복된 단어　'+top.map(([w,n])=>w+' ('+n+')').join(' · '))
 const more=add('details','');add('summary','나머지 기사 '+Math.max(0,items.length-5)+'건',more)
 items.forEach(({t,s,u},i)=>{const p=add('p','',i<5?out:more);link(t,u,p);add('div',s,p).style.color='#55647a'})
 if(items.length>5)out.append(more);else more.remove()
 }catch{status.textContent='기사 표시 오류'}
 }
 }
 if(bar.firstElementChild)bar.firstElementChild.click()
}).toString()
 const payload=JSON.stringify({newsSettings,feed}).replaceAll('<','\\u003c')
 const html=fs.readFileSync(path,'utf8')
 const anchor='<section class="panel daily-panel',fn='function renderDailyTable(weekStart) {'
 if(!html.includes(anchor)||!html.includes(fn))throw Error('Daily dashboard markup changed')
 fs.writeFileSync(path,html.replace(anchor,()=>panel+'<script type="application/json" id="newsPayload">'+payload+'</script>'+anchor).replace(fn,()=>fn+'\n'+ui+';\nshowNews(weekStart)\n'))
}
build()
