"""P0 conversion verification tests using synthetic/sanitized DOCX fixtures."""
import io
import tempfile
import unittest
import zipfile
from pathlib import Path

from docx import Document
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from lxml import etree
from PIL import Image

from manual_factory.prd_parser import extract_candidates, parse_docx
from manual_factory.prd_richtext import count_images_and_tables, extract_asset_ids, has_substantive_content, remap_asset_ids
from manual_factory.prd_word import render_prd_word

W = '{http://schemas.openxmlformats.org/wordprocessingml/2006/main}'
A = '{http://schemas.openxmlformats.org/drawingml/2006/main}'


def _png_bytes(color=(36, 93, 140), size=(120, 80)) -> bytes:
    buf = io.BytesIO()
    Image.new('RGB', size, color).save(buf, format='PNG')
    return buf.getvalue()


def _build_synthetic_prd_docx(path: Path) -> None:
    doc = Document()
    doc.add_heading('融合平台需求规格说明书', level=1)
    doc.add_heading('智算模块', level=2)
    doc.add_heading('开发环境', level=3)
    doc.add_heading('需求说明', level=4)

    # 1. Three-section subfeature with merged table + image-in-cell + caption + list
    doc.add_heading('创建开发环境', level=5)
    doc.add_heading('前提条件', level=6)
    doc.add_paragraph('用户已登录平台并具备项目资源配额。')
    doc.add_heading('需求说明', level=6)
    p = doc.add_paragraph('支持通过表单配置规格并创建实例：')
    p.add_run('关键参数').bold = True
    doc.add_paragraph('第一步：选择镜像与计算规格。', style='List Bullet')
    doc.add_paragraph('第二步：挂载持久化存储卷。', style='List Bullet')

    # Table with colspan + rowspan + image inside a table cell
    tbl = doc.add_table(rows=3, cols=3)
    tbl.cell(0, 0).text = '分组'
    tbl.cell(0, 1).text = '参数名称'
    tbl.cell(0, 2).text = '说明与示例'
    # Horizontal merge on row 1 (cols 1..2)
    tbl.cell(1, 0).text = '基础配置'
    merged_h = tbl.cell(1, 1).merge(tbl.cell(1, 2))
    merged_h.text = '实例名称与镜像版本（跨两列合并）'
    # Vertical merge on col 0 (rows 1..2)
    tbl.cell(1, 0).merge(tbl.cell(2, 0))
    tbl.cell(2, 1).text = '预览截图'
    cell_p = tbl.cell(2, 2).paragraphs[0]
    cell_p.add_run('界面示意：')
    cell_p.add_run().add_picture(io.BytesIO(_png_bytes((15, 118, 110))), width=1200000)

    # Standalone image + figure caption
    img_p = doc.add_paragraph()
    img_p.add_run().add_picture(io.BytesIO(_png_bytes((37, 99, 235))), width=1800000)
    doc.add_paragraph('图 1 创建开发环境界面示意图')

    doc.add_heading('约束及异常管理', level=6)
    doc.add_paragraph('配额不足时阻止提交并提示具体差额。')

    # 2. Historical supercomputing subfeature (missing 前提条件, merges 需求概述/输入输出/主要流程描述)
    doc.add_heading('超算历史模块', level=2)
    doc.add_heading('系统日志（未开发）', level=3)
    doc.add_heading('需求概述', level=4)
    doc.add_paragraph('记录集群作业与系统审计日志。')
    doc.add_heading('输入输出', level=4)
    doc.add_paragraph('输入查询时间范围，输出分页日志列表。')
    doc.add_heading('主要流程描述', level=4)
    doc.add_paragraph('管理员选择时间范围后触发检索。')
    doc.add_heading('约束及异常管理', level=4)
    doc.add_paragraph('单次查询跨度不超过 90 天。')

    doc.save(path)


class PrdP0ConversionTests(unittest.TestCase):
    def test_roundtrip_merged_table_cell_image_caption_and_historical_mapping(self):
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            src = tmp_path / 'synthetic-prd.docx'
            _build_synthetic_prd_docx(src)

            parsed = parse_docx(src, tmp_path / 'parsed')
            outline, candidates = extract_candidates(parsed, filename=src.name, product_line='ai_compute')

            self.assertGreaterEqual(len(outline), 10)
            self.assertEqual(len(candidates), 2)

            c_dev = candidates[0]
            self.assertEqual(c_dev['title'], '创建开发环境')
            self.assertEqual(c_dev['mapping_mode'], 'three_section')
            self.assertEqual(c_dev['implementation_status'], 'implemented')
            self.assertEqual(c_dev['pending_items'], [])
            imgs, tbls = count_images_and_tables(c_dev['description'])
            self.assertEqual(tbls, 1)
            self.assertEqual(imgs, 2)  # 1 inside table cell + 1 standalone figure

            c_log = candidates[1]
            self.assertEqual(c_log['title'], '系统日志（未开发）')
            self.assertEqual(c_log['mapping_mode'], 'historical_merged')
            self.assertEqual(c_log['implementation_status'], 'not_developed')
            self.assertTrue(any('前提条件' in item for item in c_log['pending_items']))
            self.assertFalse(has_substantive_content(c_log['preconditions'], allow_explicit_none=True))
            self.assertTrue(has_substantive_content(c_log['description']))

            # Simulate web rich-text JSON edit: update constraints & render to DOCX
            assets = {}
            mapping = {}
            for im in parsed['images']:
                old_id = f'img-{im["index"]}'
                new_id = f'pas_{im["index"]:032x}'
                mapping[old_id] = new_id
                assets[new_id] = (tmp_path / 'parsed' / im['file']).read_bytes()

            desc_mapped = remap_asset_ids(c_dev['description'], mapping)
            self.assertEqual(len(extract_asset_ids(desc_mapped)), 2)

            out_docx = tmp_path / 'out.docx'
            report = render_prd_word(
                {
                    'document_title': '合成测试需求规格说明书',
                    'project_name': '测试项目',
                    'delivery_kind': 'formal',
                    'metadata': {'customer': '测试客户', 'platform_name': '测试平台', 'version_label': 'V1.0', 'release_date': '2026-12-10'},
                    'outline': [
                        {'level': 1, 'title': '功能需求', 'node_kind': 'section'},
                        {
                            'level': 2,
                            'title': c_dev['title'],
                            'node_kind': 'requirement',
                            'implementation_status': c_dev['implementation_status'],
                            'pending_items': [],
                            'preconditions': remap_asset_ids(c_dev['preconditions'], mapping),
                            'description': desc_mapped,
                            'constraints': remap_asset_ids(c_dev['constraints'], mapping),
                        },
                    ],
                },
                assets,
                out_docx,
            )
            self.assertEqual(report['tables'], 1)
            self.assertEqual(report['images'], 2)
            self.assertEqual(report['diagnostics'], [])

            # Reopen and inspect OOXML for gridSpan, vMerge, image-in-table, and 3-section non-TOC labels
            reopened = Document(out_docx)
            heading_texts = [p.text for p in reopened.paragraphs if p.style and p.style.name.startswith('Heading')]
            section_label_texts = [p.text for p in reopened.paragraphs if p.style and p.style.name == 'PRD Section Label']
            self.assertIn('创建开发环境', heading_texts)
            for label in ('前提条件', '需求说明', '约束及异常管理'):
                self.assertNotIn(label, heading_texts)
                self.assertIn(label, section_label_texts)

            with zipfile.ZipFile(out_docx) as z:
                root = etree.fromstring(z.read('word/document.xml'))
                self.assertGreaterEqual(len(root.findall('.//' + W + 'gridSpan')), 1)
                self.assertGreaterEqual(len(root.findall('.//' + W + 'vMerge')), 2)
                tbl_imgs = sum(len(list(t.iter(A + 'blip'))) for t in root.findall('.//' + W + 'tbl'))
                self.assertEqual(tbl_imgs, 1)
                toc_links = [l for l in root.findall('.//' + W + 'hyperlink') if l.get(W + 'anchor')]
                self.assertGreaterEqual(len(toc_links), 2)
                for link in toc_links:
                    self.assertRegex(link.get(W + 'anchor') or '', r'^_Toc\d+$')
                    self.assertEqual(link.get(W + 'history'), '1')
                    self.assertIsNone(link.get(W + 'tooltip'))

    def test_normalize_toc_hyperlinks_fixes_libreoffice_anchors_and_switches(self):
        from manual_factory.word_fields import normalize_toc_hyperlinks
        with tempfile.TemporaryDirectory() as tmp:
            docx_path = Path(tmp) / 'lo_toc.docx'
            doc = Document()
            doc.add_paragraph('目录')
            p_toc = doc.add_paragraph()
            p_toc._p.append(etree.fromstring(
                '<w:r xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:fldChar w:fldCharType="begin"/></w:r>'
            ))
            p_toc._p.append(etree.fromstring(
                '<w:r xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:instrText xml:space="preserve"> TOC \\z \\o "1-7" \\u \\h</w:instrText></w:r>'
            ))
            p_toc._p.append(etree.fromstring(
                '<w:r xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:fldChar w:fldCharType="separate"/></w:r>'
            ))
            p_toc._p.append(etree.fromstring(
                '<w:hyperlink xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" w:anchor="__RefHeading___Toc9289_4174104921" w:tooltip="项目概述">'
                '<w:r><w:t>1 项目概述</w:t></w:r><w:r><w:tab/><w:t>2</w:t></w:r>'
                '</w:hyperlink>'
            ))
            p_toc._p.append(etree.fromstring(
                '<w:r xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:fldChar w:fldCharType="end"/></w:r>'
            ))
            h1 = doc.add_heading('项目概述', level=1)
            h1._p.insert(1, etree.fromstring(
                '<w:bookmarkStart xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" w:id="0" w:name="__RefHeading___Toc9289_4174104921"/>'
            ))
            h1._p.append(etree.fromstring(
                '<w:bookmarkEnd xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" w:id="0"/>'
            ))
            doc.save(docx_path)

            normalize_toc_hyperlinks(docx_path)

            with zipfile.ZipFile(docx_path) as z:
                root = etree.fromstring(z.read('word/document.xml'))
                instrs = [n.text for n in root.iter(W + 'instrText')]
                self.assertIn(' TOC \\o "1-7" \\h \\z \\u ', instrs)
                links = root.findall('.//' + W + 'hyperlink')
                self.assertEqual(len(links), 1)
                anchor = links[0].get(W + 'anchor')
                self.assertRegex(anchor or '', r'^_Toc\d+$')
                self.assertEqual(links[0].get(W + 'history'), '1')
                self.assertIsNone(links[0].get(W + 'tooltip'))
                self.assertIn('2', ''.join(links[0].itertext()))
                bm_names = [b.get(W + 'name') for b in root.findall('.//' + W + 'bookmarkStart')]
                self.assertIn(anchor, bm_names)
                self.assertNotIn('__RefHeading___Toc9289_4174104921', bm_names)


if __name__ == '__main__':
    unittest.main()
