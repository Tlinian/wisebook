import concurrent.futures
import json
import pathlib
import re
import sys
import requests
from html.parser import HTMLParser

sys.stdout.reconfigure(encoding='utf-8')
ROOT = pathlib.Path(__file__).parent

class Text(HTMLParser):
    def __init__(self):
        super().__init__(); self.out=[]; self.links=[]; self.skip=0
    def handle_starttag(self,t,a):
        if t in ['script','style']: self.skip+=1
        d=dict(a)
        if t=='a' and d.get('href'):self.links.append({'text':d.get('title',''),'href':d['href']})
    def handle_endtag(self,t):
        if t in ['script','style']:self.skip=max(0,self.skip-1)
    def handle_data(self,d):
        if not self.skip and d.strip():self.out.append(d.strip())

def get(u):
    r=requests.get(u,timeout=(7,15),headers={'User-Agent':'Wisebook-market-research'});r.raise_for_status();return r

def repo(n):
    try:
        d=get('https://api.github.com/repos/'+n).json()
        v={k:d.get(k) for k in ['full_name','html_url','description','archived','pushed_at','updated_at','stargazers_count','language','homepage','default_branch']}
        v['license']=d.get('license')
        b=d['default_branch']
        r=get('https://api.github.com/repos/'+n+'/readme').json()
        import base64
        body=base64.b64decode(r['content']).decode('utf-8')
        (ROOT/(n.replace('/','__')+'.md')).write_text(body,encoding='utf-8')
        v['readme_file']=n.replace('/','__')+'.md'
        try:
            rel=get('https://api.github.com/repos/'+n+'/releases/latest').json()
            v['latest_release']={k:rel.get(k) for k in ['tag_name','published_at','html_url']}
        except Exception as e:v['release_error']=str(e)
        return v
    except Exception as e:return {'repo':n,'error':str(e)}

def page(u):
    try:
        r=get(u);p=Text();p.feed(r.content.decode('utf-8',errors='replace'))
        return {'url':u,'final_url':r.url,'text':'\n'.join(p.out),'links':p.links}
    except Exception as e:return {'url':u,'error':str(e)}

if __name__=='__main__':
    if sys.argv[1]=='repos':
        names=['mayswind/ezbookkeeping','actualbudget/actual','firefly-iii/firefly-iii','jameskokoska/Cashew','maybe-finance/maybe','we-promise/sure']
        with concurrent.futures.ThreadPoolExecutor(max_workers=6) as pool:out=list(pool.map(repo,names))
        (ROOT/'github_projects.json').write_text(json.dumps(out,ensure_ascii=False,indent=2),encoding='utf-8')
        print(json.dumps(out,ensure_ascii=False,indent=2))
    elif sys.argv[1]=='search':
        qs=['AI 记账 in:name,description,readme','记账 小程序 in:name,description','小红书 小组件 in:name,description,readme']
        out=[]
        for q in qs:
            try:
                r=requests.get('https://api.github.com/search/repositories',params={'q':q,'sort':'stars','per_page':8},timeout=(7,15))
                r.raise_for_status(); d=r.json()
                out.append({'query':q,'total':d.get('total_count'),'repos':[{k:x.get(k) for k in ['full_name','html_url','description','license','archived','pushed_at','stargazers_count']} for x in d.get('items',[])]})
            except Exception as e:out.append({'query':q,'error':str(e)})
        (ROOT/'github_search.json').write_text(json.dumps(out,ensure_ascii=False,indent=2),encoding='utf-8');print(json.dumps(out,ensure_ascii=False,indent=2))
    else:
        urls=json.load(open(sys.argv[1],encoding='utf-8'))
        with concurrent.futures.ThreadPoolExecutor(max_workers=6) as pool:out=list(pool.map(page,urls))
        (ROOT/'product_pages.json').write_text(json.dumps(out,ensure_ascii=False,indent=2),encoding='utf-8')
        for p in out:print(json.dumps(p,ensure_ascii=False)[:16000],flush=True)
