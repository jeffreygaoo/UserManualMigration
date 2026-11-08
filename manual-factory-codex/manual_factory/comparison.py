"""Bounded, read-only chapter comparisons. Never interprets source markup."""
import difflib
from .errors import FactoryError


def compare(before,after):
    left,right=(before or '').splitlines(keepends=True),(after or '').splitlines(keepends=True)
    if max(len(before or ''),len(after or ''))>100000 or max(len(left),len(right))>2000:
        raise FactoryError('DIFF_LIMIT','Chapter is too large for inline comparison')
    return {'changed':before!=after,'baseline_exists':before is not None,'project_exists':after is not None,
            'unified':''.join(difflib.unified_diff(left,right,fromfile='标准版本',tofile='项目版本',n=3))}
