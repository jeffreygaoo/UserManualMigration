"""Detect assistant workflow narration; never truncate a candidate to fix it."""
import re

def has_action_narration(text):
    # Ignore quoted examples and fenced code; inspect only prose at document edges.
    from .replacements import protected_ranges
    ranges=protected_ranges(text)
    lines=[];offset=0
    for line in text.splitlines(keepends=True):
        value=line.strip()
        covered=any(a<=offset<b for a,b in ranges)
        if value and not covered and not value.startswith(('>','#','```','~~~')):lines.append(value)
        offset+=len(line)
    if not lines:return False
    first=' '.join(lines[:2])[:800];last=' '.join(lines[-2:])[-1200:]
    lead=r"^(?:我(?:会|将|先|来|准备|接下来)|接下来我|首先我).{0,60}(?:查看.{0,16}(?:目录|文档|文件|格式)|检查.{0,16}(?:目录|文件|格式)|确定.{0,16}(?:位置|命名)|(?:新增|创建|修改|编写).{0,16}(?:正文|文件|文章)|保持文章|阅读现有)"
    english=r"^I(?: will|'ll| am going to| plan to) (?:first )?(?:inspect|review|check|create|write|update)\b"
    tail=r"(?:^|[。！!?]\s*)(?:我已(?:经)?(?:完成|创建|新增|修改)|已(?:完成|创建|新增|修改).{0,20}(?:文章|文件|文档)|如(?:果)?(?:你|您)需要.{0,50}我(?:可以|还能)|I have (?:created|updated|completed))"
    return bool(re.search(lead,first) or re.search(english,first,re.I) or re.search(tail,last,re.I))
