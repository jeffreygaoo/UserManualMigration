"""Locate MDX/HTML syntax without executing it or rewriting source offsets.

This is a conservative lexer, not an MDX renderer. Ambiguous or unfinished
expressions remain protected through EOF; text between ordinary tags is prose.
"""
import re


def quoted_end(text,start):
    quote=text[start];i=start+1
    while i<len(text):
        if text[i]=='\\': i+=2
        elif text[i]==quote: return i+1
        else: i+=1
    return len(text)


def template_end(text,start,depth):
    i=start+1
    while i<len(text):
        if text[i]=='\\': i+=2
        elif text[i]=='`': return i+1
        elif text.startswith('${',i): i=expression_end(text,i+1,depth+1)
        else: i+=1
    return len(text)


def expression_end(text,start,depth=0):
    if depth>80: return len(text)
    nesting=1;i=start+1
    while i<len(text):
        ch=text[i]
        if ch in "\"'": i=quoted_end(text,i);continue
        if ch=='`': i=template_end(text,i,depth+1);continue
        if text.startswith('//',i):
            end=text.find('\n',i+2);i=len(text) if end<0 else end+1;continue
        if text.startswith('/*',i):
            end=text.find('*/',i+2);i=len(text) if end<0 else end+2;continue
        if ch=='/':
            # Ignore braces in regex literals. If division resembles a regex,
            # protecting more source is preferable to editing executable text.
            j=i+1;in_class=False
            while j<len(text) and text[j] not in '\r\n':
                if text[j]=='\\': j+=2;continue
                if text[j]=='[': in_class=True
                elif text[j]==']': in_class=False
                elif text[j]=='/' and not in_class: i=j+1;break
                j+=1
            else: i+=1;continue
            continue
        if ch=='{': nesting+=1
        elif ch=='}':
            nesting-=1
            if nesting==0: return i+1
        i+=1
    return len(text)


def tag_end(text,start):
    i=start+1
    while i<len(text):
        if text[i] in "\"'": i=quoted_end(text,i)
        elif text[i]=='{': i=expression_end(text,i)
        elif text[i]=='>': return i+1
        else: i+=1
    return len(text)


def attribute_text_ranges(text,start,end,fields=None):
    if fields is None: fields={'title','label','description','placeholder','alt'}
    i=start+1;result=[]
    while i<end:
        match=re.match(r'([A-Za-z_][\w:.-]*)\s*=\s*',text[i:end])
        if not match: i+=1;continue
        name=match[1];i+=match.end()
        if i>=end: break
        value_start=None;value_end=None
        if text[i] in "\"'":
            finish=quoted_end(text,i);value_start=i+1;value_end=finish-1;i=finish
        elif text[i]=='{':
            finish=expression_end(text,i);inner=i+1
            while inner<finish and text[inner].isspace(): inner+=1
            if inner<finish and text[inner] in "\"'":
                quoted=quoted_end(text,inner)
                if text[quoted:finish-1].strip()=='':value_start=inner+1;value_end=quoted-1
            i=finish
        else:
            while i<end and not text[i].isspace() and text[i]!='>': i+=1
        if name in fields and value_start is not None and not any(c in text[value_start:value_end] for c in '{}<>\\'):
            result.append((value_start,value_end))
    return result


def statement_end(text,start):
    i=start
    while i<len(text):
        ch=text[i]
        if ch in "\"'": i=quoted_end(text,i);continue
        if ch=='`': i=template_end(text,i,0);continue
        if text.startswith('/*',i):
            end=text.find('*/',i+2);i=len(text) if end<0 else end+2;continue
        if text.startswith('//',i):
            end=text.find('\n',i+2);return len(text) if end<0 else end
        if ch=='{': i=expression_end(text,i);continue
        if ch in '[(':
            # Wrap multiline declarations so embedded newlines do not expose JS.
            close=']' if ch=='[' else ')';stack=[close];i+=1
            while i<len(text) and stack:
                ch=text[i]
                if ch in "\"'": i=quoted_end(text,i);continue
                if ch=='`': i=template_end(text,i,0);continue
                if ch=='{': i=expression_end(text,i);continue
                if ch in '[(': stack.append(']' if ch=='[' else ')')
                elif ch==stack[-1]: stack.pop()
                i+=1
            continue
        if ch==';': return i+1
        if ch=='\n':
            # A trailing operator means the declaration continues on the next line.
            if text[start:i].rstrip().endswith(('=',',','=>','from','\\')): i+=1;continue
            return i
        i+=1
    return len(text)


def syntax_ranges(body,base_ranges):
    ranges=[(a,b,'代码、图片、链接地址或变量占位符') for a,b in base_ranges]
    # Skip existing Markdown-protected regions while scanning MDX syntax.
    base=sorted(base_ranges);cursor=0;i=0
    while i<len(body):
        while cursor<len(base) and base[cursor][1]<=i: cursor+=1
        if cursor<len(base) and base[cursor][0]<=i<base[cursor][1]: i=base[cursor][1];continue
        if body[i]=='\\': i+=2;continue
        if i==0 or body[i-1]=='\n':
            statement=re.match(r'[ \t]{0,3}(?:import|export)\s',body[i:])
            if statement:
                end=statement_end(body,i);ranges.append((i,end,'导入或导出语句'));i=end;continue
            directive=re.match(r'[ \t]{0,3}:::+[A-Za-z_-]*',body[i:])
            if directive:
                end=i+directive.end();ranges.append((i,end,'提示框标记'));i=end;continue
        if body.startswith('<!--',i) or body.startswith('<![CDATA[',i):
            marker='-->' if body.startswith('<!--',i) else ']]>'
            end=body.find(marker,i+4);end=len(body) if end<0 else end+len(marker)
            ranges.append((i,end,'HTML 注释或原样数据'));i=end;continue
        if body[i]=='<' and re.match(r'<(?:/?[A-Za-z][\w.:-]*\b|/?\s*>|[!?])',body[i:]):
            end=tag_end(body,i)
            name=re.match(r'<([A-Za-z][\w.:-]*)',body[i:])
            if name and name[1].lower() in ('script','style','pre','code','textarea') and not body[i:end].rstrip().endswith('/>'):
                closing=re.search(r'</'+re.escape(name[1])+r'\s*>',body[end:],re.I)
                end=len(body) if closing is None else end+closing.end()
                reason='代码或原样文本元素'
            else: reason='组件或 HTML 标签、属性'
            ranges.append((i,end,reason));i=end;continue
        if body[i]=='{':
            end=expression_end(body,i);ranges.append((i,end,'MDX 表达式'));i=end;continue
        i+=1
    return ranges
