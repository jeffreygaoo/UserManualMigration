"""Executed only by LibreOffice's Python with UNO, for generated documents."""
import sys,time
from pathlib import Path
import uno
from com.sun.star.beans import PropertyValue
from com.sun.star.document.MacroExecMode import NEVER_EXECUTE
from com.sun.star.document.UpdateDocMode import NO_UPDATE

def prop(name,value):
    p=PropertyValue();p.Name=name;p.Value=value;return p

def main():
    pipe,source,target=sys.argv[1:];local=uno.getComponentContext()
    resolver=local.ServiceManager.createInstanceWithContext('com.sun.star.bridge.UnoUrlResolver',local)
    deadline=time.monotonic()+30
    while True:
        try:ctx=resolver.resolve('uno:pipe,name='+pipe+';urp;StarOffice.ComponentContext');break
        except Exception:
            if time.monotonic()>deadline:raise
            time.sleep(.2)
    desktop=ctx.ServiceManager.createInstanceWithContext('com.sun.star.frame.Desktop',ctx);doc=None
    try:
        doc=desktop.loadComponentFromURL(Path(source).as_uri(),'_blank',0,(prop('Hidden',True),prop('MacroExecutionMode',NEVER_EXECUTE),prop('UpdateDocMode',NO_UPDATE)))
        if doc is None:raise RuntimeError('load failed')
        for _ in range(2):
            doc.getTextFields().refresh()
            indexes=doc.getDocumentIndexes()
            if indexes.getCount()==0:raise RuntimeError('native TOC missing')
            for i in range(indexes.getCount()):indexes.getByIndex(i).update()
        doc.storeAsURL(Path(target).as_uri(),(prop('FilterName','Office Open XML Text'),prop('Overwrite',True)))
    finally:
        if doc is not None:doc.close(True)
        desktop.terminate()

if __name__=='__main__':main()
