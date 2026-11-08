"""Remove inherited theme font selectors without changing retained templates."""
from docx import Document
from docx.oxml.ns import qn
from manual_factory.word_templates import ROOT
from manual_factory.storage import canonical,digest


def main():
    reference=ROOT/'manual-zh-v2/reference.docx'
    destination=ROOT/'manual-zh-v3'
    if destination.exists(): raise SystemExit('Version already exists')
    doc=Document(reference)
    for fonts in doc.styles.element.xpath('.//w:rFonts'):
        for attribute in list(fonts.attrib):
            if attribute.rsplit('}',1)[-1].lower().endswith('theme'):
                del fonts.attrib[attribute]
    for style in doc.styles:
        if style.name.startswith('Heading ') or style.name in ('Title','Subtitle'):
            fonts=style.element.get_or_add_rPr().get_or_add_rFonts()
            for key,value in [('ascii','Arial'),('hAnsi','Arial'),('eastAsia','Microsoft YaHei')]:
                fonts.set(qn('w:'+key),value)
    destination.mkdir(parents=True)
    doc.save(destination/'reference.docx')
    identity={'id':'manual-zh-v3','sha256':digest((destination/'reference.docx').read_bytes()),'renderer_version':3}
    (destination/'manifest.json').write_bytes(canonical({'identity':identity,'design_version':'3.0','reference_sha256':digest(reference.read_bytes()),'visual_qa':'not_run'}))
    print(identity)


if __name__=='__main__': main()
