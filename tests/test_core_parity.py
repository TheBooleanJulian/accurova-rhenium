"""Browser-only core modules (studio/js/core) parity against the Python engine.

Runs the ES modules in Node and checks edit-list arithmetic, colour maths and caption helpers against
edl.py, longform.py, subs.py and captions.py. Skipped when Node is not installed.
"""
import json, os, shutil, subprocess, sys
import pytest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
NODE = shutil.which('node')
pytestmark = pytest.mark.skipif(not NODE, reason='node not installed')

from edl import Edl  # noqa: E402
import longform  # noqa: E402
import subs  # noqa: E402
import captions  # noqa: E402

CASES = [
    [{'in': 0, 'out': 2}, {'in': 5, 'out': 6.5}],
    [{'in': 10, 'out': 12.4}, {'in': 0.0333, 'out': 1.9, 'transition': {'type': 'fade', 'dur': 0.5}},
     {'in': 3, 'out': 3.2, 'transition': {'type': 'dip_black', 'dur': 1.0}}, {'in': 20, 'out': 25, 'transition': {'type': 'zoom'}}],
    [{'in': 1, 'out': 1.03}, {'in': 4, 'out': 8, 'transition': {'type': 'bogus', 'dur': 0.5}}],
]
WORDS = [{'w': f'w{i}' + ('.' if i in (6, 19) else ',' if i == 12 else ''), 'start': i * 0.37, 'end': i * 0.37 + 0.3} for i in range(70)]
GRADES = [{}, {'exposure': 0.5, 'temperature': -0.4, 'tint': 0.3, 'saturation': 1.4}, {'saturation': 0}]


def _uri(rel):
    from pathlib import Path
    return (Path(ROOT) / rel).as_uri()


def run_js():
    code = f"""
import {{ buildEdl, clipAt, srcAt, toEdit, toEditFwd, remapWords }} from {json.dumps(_uri('studio/js/core/edl.js'))};
import {{ gradeMatrix, rotZoom }} from {json.dumps(_uri('studio/js/core/grade.js'))};
import {{ groupWords, splitLines, lineCues, wordEvents, cleanWord, prepWords }} from {json.dumps(_uri('studio/js/core/subs.js'))};
const cases = {json.dumps(CASES)}, words = {json.dumps(WORDS)}, grades = {json.dumps(GRADES)};
const res = cases.map(c => {{
  const E = buildEdl(c, 30);
  const probes = [];
  for (let t = 0; t < E.dur; t += 0.137) probes.push([clipAt(E, t), srcAt(E, t)[1]]);
  const back = [0.5, 1.0, 3.1, 5.5, 11, 22, 30].map(s => [toEdit(E, s), toEditFwd(E, s)]);
  return {{ dur: E.dur, sf: E.clips.map(x => x.sf), ov: E.clips.map(x => x.ov), probes, back,
           words: remapWords(E, words).map(w => [w.w, w.start]) }};
}});
const out = {{ edl: res, grades: grades.map(g => gradeMatrix(g)), rot: [rotZoom(3, 1920, 1080), rotZoom(-7.5, 1080, 1920)],
  subs: {{
    groups: groupWords(words, 3, 22),
    splits: ['short text', 'hello world again', 'one two three four five six'].map(t => splitLines(t, 10)),
    cues: lineCues(words, 20, 2, 6, 0.8),
    events: wordEvents(words, 2, 22),
    clean: [cleanWord('um,', {{}}, true), cleanWord('acurova', {{ acurova: 'Accurova' }}), cleanWord('rhenium.', {{ rhenium: 'Rhenium' }}, false)],
    prep: prepWords({{ length: 2 }} && words.slice(0, 8), {{ w0: 'Zero' }}, false),
  }} }};
console.log(JSON.stringify(out));
"""
    r = subprocess.run([NODE, '--input-type=module', '-e', code], capture_output=True, text=True, check=True)
    return json.loads(r.stdout)


def _tuples(x):
    if isinstance(x, (list, tuple)):
        return [_tuples(v) for v in x]
    if isinstance(x, dict):
        return {k: _tuples(v) for k, v in x.items()}
    return x


def test_core_edl_and_grade_match_python():
    js = run_js()
    for case, got in zip(CASES, js['edl']):
        e = Edl(case, 30)
        assert got['dur'] == pytest.approx(e.dur)
        assert got['sf'] == [c['sf'] for c in e.clips] and got['ov'] == [c['ov'] for c in e.clips]
        k = 0
        t = 0.0
        while t < e.dur:
            assert got['probes'][k][0] == e.clip_at(t), (case, t)
            assert got['probes'][k][1] == pytest.approx(e.src_time(t)), (case, t)
            k += 1
            t += 0.137
        for (a, b), s in zip(got['back'], [0.5, 1.0, 3.1, 5.5, 11, 22, 30]):
            want = e.to_edit(s)
            assert (a is None) == (want is None) and (a is None or a == pytest.approx(want))
            assert b == pytest.approx(e.to_edit_forward(s))
        py_words = [[w['w'], w['start']] for w in e.remap_words(WORDS)]
        assert [w[0] for w in got['words']] == [w[0] for w in py_words]
        assert [w[1] for w in got['words']] == pytest.approx([w[1] for w in py_words])
    for g, m in zip(GRADES, js['grades']):
        assert sum(m, []) == pytest.approx(sum(longform.grade_matrix(g), []))
    assert js['rot'][0] == pytest.approx(longform.rotate_zoom(3, 1920, 1080))
    assert js['rot'][1] == pytest.approx(longform.rotate_zoom(-7.5, 1080, 1920))


def test_core_subs_match_python():
    js = run_js()['subs']
    # group_words
    py_groups = _tuples(captions.group_words(WORDS, 3, 22))
    assert js['groups'] == py_groups
    # split_lines
    assert js['splits'] == [subs.split_lines(t, 10) for t in ['short text', 'hello world again', 'one two three four five six']]
    # line_cues
    py_cues = subs.line_cues(WORDS, 20, 2, 6, 0.8)
    assert len(js['cues']) == len(py_cues)
    for got, want in zip(js['cues'], py_cues):
        assert got['start'] == pytest.approx(want['start'])
        assert got['end'] == pytest.approx(want['end'])
        assert got['lines'] == want['lines']
    # word_events
    py_ev = _tuples(subs.word_events(WORDS, 2, 22))
    assert len(js['events']) == len(py_ev)
    for got, want in zip(js['events'], py_ev):
        assert got[0] == pytest.approx(want[0]) and got[1] == pytest.approx(want[1])
        assert got[2] == want[2] and got[3] == want[3]
    # clean / prep_words
    fixes = {'acurova': 'Accurova', 'rhenium': 'Rhenium'}
    assert js['clean'] == [captions.clean('um,', {}, True), captions.clean('acurova', fixes, False), captions.clean('rhenium.', fixes, False)]
    py_prep = _tuples(subs.prep_words(WORDS[:8], {'w0': 'Zero'}, False))
    assert js['prep'] == py_prep
