import concurrent.futures,json,pathlib,sys,requests
from collect_sources import page,repo
sys.stdout.reconfigure(encoding='utf-8')
root=pathlib.Path(__file__).parent
urls=[
 'https://ezbookkeeping.mayswind.net/features/',
 'https://ezbookkeeping.mayswind.net/zh_Hans/',
 'https://raw.githubusercontent.com/mayswind/ezbookkeeping/main/LICENSE',
 'https://actualbudget.org/docs/api/',
 'https://docs.firefly-iii.org/',
 'https://raw.githubusercontent.com/we-promise/sure/main/docs/clients.md',
 'https://raw.githubusercontent.com/we-promise/sure/main/docs/hosting/docker.md',
 'https://apps.apple.com/cn/app/id1572969723',
 'https://apps.apple.com/cn/app/id1484262528'
]
with concurrent.futures.ThreadPoolExecutor(max_workers=6) as pool:out=list(pool.map(page,urls))
(root/'verified_candidates.json').write_text(json.dumps(out,ensure_ascii=False,indent=2),encoding='utf-8')
for p in out:
 print(p['url'])
 if 'text' in p:
  lines=p['text'].splitlines()
  terms=['AI','LLM','OpenAI','Chinese','Budget','budget','API','MIT','Permission','小程序','自动','智能','购买','¥','￥','会员','元','MCP']
  for i,l in enumerate(lines):
   if any(t in l for t in terms): print(' '.join(lines[max(0,i-1):i+3])[:900])
 else: print(p)

apps=[]
for q in ['随手记','智账']:
 try:
  d=requests.get('https://itunes.apple.com/search',params={'term':q,'country':'cn','entity':'software','limit':4},timeout=(7,15)).json()
  for v in d.get('results',[]):
   apps.append({k:v.get(k) for k in ['trackName','trackId','trackViewUrl','description','currentVersionReleaseDate']})
 except Exception as e:print(q,str(e))
(root/'additional_apps.json').write_text(json.dumps(apps,ensure_ascii=False,indent=2),encoding='utf-8')
for v in apps: print(json.dumps(v,ensure_ascii=False)[:2800])
