"""The same bounded table layout is used by preflight and Word rendering."""
from .errors import FactoryError


def table_plan(element):
    rows=element.xpath('./tr|./thead/tr|./tbody/tr|./tfoot/tr')
    if len(rows)>2000: raise FactoryError('TABLE_LIMIT','Word table exceeds 2000 rows')
    grid,placements={},[]
    for y,row in enumerate(rows):
        column=0
        for cell in row:
            if cell.tag not in ('td','th'): continue
            while (y,column) in grid: column+=1
            try: rs,cs=int(cell.get('rowspan','1')),int(cell.get('colspan','1'))
            except ValueError: raise FactoryError('TABLE_SPAN_UNSUPPORTED','Invalid table span') from None
            if not 1<=rs<=100 or not 1<=cs<=30 or y+rs>len(rows) or column+cs>30:
                raise FactoryError('TABLE_LIMIT','Invalid or excessive table dimensions')
            for target_y in range(y,y+rs):
                for target_x in range(column,column+cs):
                    if (target_y,target_x) in grid:
                        raise FactoryError('TABLE_SPAN_UNSUPPORTED','Overlapping table spans')
                    grid[target_y,target_x]=cell
            placements.append((y,column,rs,cs,cell)); column+=cs
    return rows,placements,max((x for _,x in grid),default=0)+1
