import concurrent.futures
import html
import json
import re
import sys
import urllib.parse
import urllib.request
from html.parser import HTMLParser

sys.stdout.reconfigure(encoding='utf-8')

class Parser(HTMLParser):
    def __init__(self):
        super().__init__()
        self.results = []
        self.current = None
        self.depth = 0
        self.skip = 0
    def handle_starttag(self, tag, attrs):
        a = dict(attrs)
        if tag == 'li' and 'b_algo' in a.get('class', '').split():
            self.current = {'text': '', 'links': []}
            self.depth = 1
        elif self.current is not None and tag == 'li':
            self.depth += 1
        if self.current is not None and tag == 'a' and a.get('href', '').startswith('http'):
            self.current['links'].append(a['href'])
    def handle_endtag(self, tag):
        if self.current is not None and tag == 'li':
            self.depth -= 1
            if self.depth == 0:
                self.current['text'] = re.sub(r'\s+', ' ', self.current['text']).strip()
                self.results.append(self.current)
                self.current = None
    def handle_data(self, data):
        if self.current is not None:
            self.current['text'] += data + ' '

def search(q):
    u = 'https://www.bing.com/search?' + urllib.parse.urlencode({'q': q, 'count': 8})
    try:
        r = urllib.request.urlopen(urllib.request.Request(u, headers={'User-Agent':'Mozilla/5.0'}), timeout=30)
        s = r.read().decode('utf-8')
        p = Parser(); p.feed(s)
        return {'query':q,'results':p.results[:8]}
    except Exception as e:
        return {'query':q,'error':str(e)}

if __name__ == '__main__':
    qs = json.load(open(sys.argv[1], encoding='utf-8'))
    with concurrent.futures.ThreadPoolExecutor(max_workers=6) as pool:
        results = list(pool.map(search, qs))
    print(json.dumps(results, ensure_ascii=False, indent=2))
