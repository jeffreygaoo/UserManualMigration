"""Read-only comparison of reference and generated DOCX styles; no visual claims."""
import argparse
import json
from pathlib import Path
from docx import Document
from docx.oxml.ns import qn


def inspect(path):
    doc = Document(path)
    section = doc.sections[0]
    styles = {}
    for name in ('Normal', 'Title', 'Heading 1', 'Heading 2', 'Heading 3', 'Heading 4'):
        style = doc.styles[name]
        fonts = style.element.find('.//'+qn('w:rFonts'))
        styles[name] = {'latin':style.font.name,
                        'east_asia':fonts.get(qn('w:eastAsia')) if fonts is not None else None,
                        'size_pt':style.font.size.pt if style.font.size else None}
    return {'page_cm':{key:round(getattr(section,key).cm, 3) for key in
                         ('page_width','page_height','top_margin','bottom_margin','left_margin','right_margin')},
            'styles':styles}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('reference', type=Path)
    parser.add_argument('generated', type=Path)
    parser.add_argument('--report', required=True, type=Path)
    args = parser.parse_args()
    reference, generated = inspect(args.reference), inspect(args.generated)
    differences = []
    for group in reference:
        for key in reference[group]:
            if reference[group][key] != generated[group][key]:
                differences.append({'group':group,'key':key,'reference':reference[group][key], 'generated':generated[group][key]})
    report = {'reference':reference,'generated':generated,'differences':differences,'visual_qa':'not_run',
              'conforms_to_reference':not differences}
    args.report.parent.mkdir(parents=True, exist_ok=True)
    args.report.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')
    print(json.dumps({'differences':len(differences), 'conforms_to_reference':not differences}))


if __name__ == '__main__':
    main()
