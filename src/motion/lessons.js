// After Effects lessons for the 학습 panel (learn.js runs them). A lesson is data: an optional
// setup that builds its practice composition, and steps.
// A step: t (what), d (how), why, path (AE menu path, shown and pointed at), key (shortcut),
// show ({ sel, text } what '보여 주기' points at when it is not the menu path; phone: the same for
// the phone layout), done(s) (true when the project shows the step is done; none: '다음' only).
// `s` (learn.js ctx): M, comp, base, sel, layers(type), layer(name), keys(layer, path), did(re),
// modal(re), toast(re), tool, usedTool(id), playing, reveal(layer).
// needs(M): the lesson is listed only when the feature it teaches exists.

import { PROP_DEFS } from './props.js';
import { SHAPE_TYPES } from './shapes.js';
import { renderHooks } from './render.js';
import { evalHooks } from './eval.js';

const W = 1920;
const H = 1080;

// ---------------------------------------------------------------- shared checks and steps

const nKeys = (s, l, path) => s.keys(l, path).length;
const eased = (s, l, path) => s.keys(l, path).some((k) => k.i?.type === 'bezier' || k.o?.type === 'bezier');
const newOf = (s, type) => s.layers(type).filter((l) => !s.base.ids.includes(l.id));

const playStep = { t: '재생해서 확인하기', d: '스페이스바를 누르면 재생합니다. 한 번 더 누르면 멈춥니다. 휴대폰에서는 화면 아래의 재생 단추를 누르세요.', key: 'Space', show: { sel: '.mo-vbar .mo-vbtn[aria-label="재생"]' }, done: (s) => s.playing };
const selectStep = (name, t = `'${name}' 레이어 선택`) => ({
  t, d: `타임라인에서 '${name}' 레이어의 이름이나 막대를 한 번 누르세요. 컴포지션 패널에서 그림을 눌러도 선택됩니다.`,
  show: { sel: '.mo-row.layer', text: name }, done: (s) => s.sel.some((l) => l.name === name),
});
const saveStep = {
  t: '프로젝트 저장', d: '파일 ▸ 저장(Ctrl+S)으로 .mmotion 프로젝트 파일을 만듭니다. 작업은 이 브라우저에도 자동 저장되지만, 파일로 두면 다른 컴퓨터에서도 열 수 있습니다.',
  path: ['파일', '저장'], key: 'Ctrl+S', done: (s) => s.toast(/저장됨/),
};

export const LESSON_GROUPS = ['기초', '키프레임 애니메이션', '레이어와 컴포지션', '시간과 출력', '더 해 보기'];

export const LESSONS = [
  // ------------------------------------------------ basics
  {
    id: 'first-comp', group: '기초', title: '첫 컴포지션 만들기', min: 5,
    intro: '애프터 이펙트의 작업은 컴포지션에서 시작합니다. 새 컴포지션을 만들고 배경(단색)과 글자를 넣은 뒤 재생해 봅니다.',
    steps: [
      {
        t: '새 컴포지션', d: '컴포지션 ▸ 새 컴포지션(Ctrl+N)을 누르고, 사전 설정은 HDTV 1080 30, 지속 시간은 0:00:05:00(5초)으로 정한 뒤 확인을 누르세요.',
        why: '컴포지션은 영상 한 편의 크기·프레임 속도·길이를 정하는 틀입니다. 레이어는 모두 컴포지션 안에 쌓입니다.',
        path: ['컴포지션', '새 컴포지션…'], key: 'Ctrl+N', done: (s) => s.comps() > s.base.comps,
      },
      {
        t: '단색 레이어로 배경 만들기', d: '레이어 ▸ 새로 만들기 ▸ 단색(Ctrl+Y)을 누르고 색을 골라 확인을 누르세요. 컴포지션 크기로 만들어집니다.',
        why: '단색 레이어는 배경이나 색면으로 자주 씁니다. 타임라인 맨 아래에 두면 배경이 됩니다.',
        path: ['레이어', '새로 만들기', '단색…'], key: 'Ctrl+Y', done: (s) => newOf(s, 'solid').length > 0,
      },
      {
        t: '텍스트 레이어 만들기', d: '레이어 ▸ 새로 만들기 ▸ 텍스트(Ctrl+Alt+Shift+T)를 누르거나, 문자 도구(Ctrl+T)로 화면을 누르고 글자를 입력하세요. 다 쓰면 Esc를 누릅니다.',
        path: ['레이어', '새로 만들기', '텍스트'], key: 'Ctrl+Alt+Shift+T', done: (s) => newOf(s, 'text').length > 0,
      },
      {
        t: '문자 패널에서 글꼴과 크기 바꾸기', d: '텍스트 레이어를 고른 채 창 ▸ 문자(Ctrl+6)에서 글꼴, 크기, 색을 바꿔 보세요. 휴대폰에서는 아래 막대의 \'문자\'를 누릅니다.',
        path: ['창', '문자'], key: 'Ctrl+6', show: { sel: '.mo-tab', text: '문자', phone: { sel: '.mo-mtool', text: '문자' } },
      },
      playStep,
      saveStep,
    ],
  },
  // ------------------------------------------------ keyframes
  {
    id: 'keys-f9', group: '키프레임 애니메이션', title: '위치·비율 키프레임과 F9', min: 7,
    intro: '공이 화면을 가로질러 가며 커지는 애니메이션을 키프레임 두 개로 만들고, F9(천천히 들어오고 나가기)로 움직임을 부드럽게 합니다.',
    setup: (api) => {
      api.comp('연습: 키프레임');
      api.solid('배경', '#1d2433');
      api.shape('ellipse', '공', [300, 540], [180, 180]);
      api.time(0);
    },
    steps: [
      selectStep('공'),
      {
        t: 'P 키로 위치만 보기', d: '레이어를 고른 채 P를 누르면 위치 속성만 펼쳐집니다. (S 비율, R 회전, T 불투명도, A 앵커 포인트)',
        key: 'P', why: '속성을 하나씩 열면 타임라인이 간단해집니다. 애프터 이펙트에서 가장 많이 쓰는 단축키입니다.',
        show: { sel: '.mo-row.layer.sel .mo-twirl' }, done: (s) => s.reveal(s.layer('공')).includes('transform.position') || s.expanded(s.layer('공')),
      },
      {
        t: '0초에서 스톱워치 켜기', d: '시간 표시기가 0초(00:00:00:00)에 있는지 보고, 위치 왼쪽의 스톱워치를 누르세요. 첫 키프레임(◆)이 생깁니다. 휴대폰에서는 아래 막대의 \'속성\'에서 위치의 스톱워치를 누릅니다.',
        key: 'Alt+Shift+P', why: '스톱워치를 켠 속성만 시간에 따라 바뀝니다. 켜는 순간 지금 시간의 값이 키프레임으로 저장됩니다.',
        show: { sel: '.mo-row.prop .mo-watch', phone: { sel: '.mo-mtool', text: '속성' } }, done: (s) => nKeys(s, s.layer('공'), 'transform.position') >= 1,
      },
      {
        t: '2초로 가서 공 옮기기', d: '타임라인 위 눈금을 눌러 2초로 가거나(Page Down은 1프레임씩) 시간 표시를 눌러 0:00:02:00을 입력한 뒤, 컴포지션 패널에서 공을 오른쪽으로 끌어 옮기세요. 두 번째 키프레임이 저절로 생깁니다.',
        why: '스톱워치가 켜진 뒤에는 값을 바꾸기만 하면 그 시간에 키프레임이 생깁니다.', show: { sel: '.mo-ruler-box' },
        done: (s) => nKeys(s, s.layer('공'), 'transform.position') >= 2,
      },
      {
        t: '비율 키프레임 넣기', d: 'Shift+S로 비율도 함께 보이게 하고, 0초에서 Alt+Shift+S(비율 키프레임 추가)를 누른 뒤 2초에서 비율을 150%로 바꾸세요.',
        key: 'Alt+Shift+S', path: ['애니메이션', '키프레임 추가', '비율'], done: (s) => nKeys(s, s.layer('공'), 'transform.scale') >= 2,
      },
      {
        t: '키프레임 고르고 F9', d: '위치 속성의 이름을 누르면 그 속성의 키프레임이 모두 골라집니다. 그대로 F9(애니메이션 ▸ 키프레임 도우미 ▸ 천천히 들어오고 나가기)를 누르면 키프레임 모양이 모래시계로 바뀝니다. 휴대폰은 아래 막대의 \'이징 F9\'.',
        key: 'F9', path: ['애니메이션', '키프레임 도우미', '천천히 들어오고 나가기'], why: '기계처럼 일정한 속도 대신, 출발할 때 천천히 빨라지고 도착할 때 천천히 멈춰 자연스럽습니다.',
        done: (s) => eased(s, s.layer('공'), 'transform.position') || eased(s, s.layer('공'), 'transform.scale'),
      },
      playStep,
    ],
  },
  {
    id: 'title-fly', group: '키프레임 애니메이션', title: '텍스트가 날아오는 타이틀', min: 7,
    intro: '제목 글자가 화면 밖에서 날아 들어오며 나타나는 타이틀을 만듭니다. 위치와 불투명도 키프레임, F9, 모션 블러를 씁니다.',
    setup: (api) => {
      api.comp('연습: 타이틀');
      api.solid('배경', '#101820');
      api.text('MY TITLE', [W / 2, H / 2]);
      api.time(0);
    },
    steps: [
      selectStep('MY TITLE', '제목 레이어 선택'),
      {
        t: '1초에서 위치 키프레임', d: '시간 표시기를 1초(0:00:01:00)로 옮긴 뒤 Alt+Shift+P를 누르세요. 지금 자리(가운데)가 도착 위치가 됩니다.',
        key: 'Alt+Shift+P', path: ['애니메이션', '키프레임 추가', '위치'], done: (s) => nKeys(s, s.layer('MY TITLE'), 'transform.position') >= 1,
      },
      {
        t: '0초에서 화면 밖으로 옮기기', d: 'Home 키로 0초에 간 뒤, 글자를 화면 왼쪽 밖으로 끌어내세요(Shift를 누르고 끌면 옆으로만 움직입니다).',
        key: 'Home', done: (s) => s.keys(s.layer('MY TITLE'), 'transform.position').some((k) => k.v[0] < 300),
      },
      {
        t: '불투명도 0% → 100%', d: 'T 키로 불투명도를 보이게 하고, 0초에서 스톱워치를 켠 뒤 값을 0%로, 1초에서 100%로 바꾸세요.',
        key: 'T', done: (s) => s.keys(s.layer('MY TITLE'), 'transform.opacity').some((k) => k.v <= 1) && nKeys(s, s.layer('MY TITLE'), 'transform.opacity') >= 2,
      },
      {
        t: 'U 키로 애니메이션된 속성만 보기', d: '레이어를 고른 채 U를 누르면 키프레임이 있는 속성만 펼쳐집니다.',
        key: 'U', path: ['애니메이션', '애니메이션된 속성 표시'], done: (s) => s.reveal(s.layer('MY TITLE')).length >= 2,
      },
      {
        t: '모든 키프레임에 F9', d: '키프레임을 끌어 상자로 모두 고르거나(Ctrl+Alt+A), 속성 이름을 Shift를 누른 채 차례로 누른 뒤 F9를 누르세요.',
        key: 'F9', done: (s) => eased(s, s.layer('MY TITLE'), 'transform.position'),
      },
      {
        t: '모션 블러 켜기', d: '레이어의 모션 블러 스위치(스위치 열의 세 번째 칸)를 켜고 타임라인 위쪽의 모션 블러 단추도 켜 두세요. 빠르게 움직일 때 번짐이 생깁니다. 휴대폰: \'레이어\' ▸ 스위치 ▸ 모션 블러.',
        path: ['레이어', '스위치', '모션 블러'], done: (s) => !!s.layer('MY TITLE')?.motionBlur,
      },
      playStep,
    ],
  },
  {
    id: 'shape-logo', group: '키프레임 애니메이션', title: '모양 레이어로 로고 애니메이션', min: 7,
    intro: '사각형 도구로 모양 레이어를 그리고, 비율과 회전 키프레임으로 로고가 튀어나오며 도는 애니메이션을 만듭니다.',
    setup: (api) => {
      api.comp('연습: 로고');
      api.solid('배경', '#f2efe9');
      api.time(0);
    },
    steps: [
      {
        t: '사각형 도구 고르기', d: '도구 막대의 사각형 도구를 누르거나 Q를 누르세요. (Q를 한 번 더 누르면 타원 도구로 바뀝니다)', key: 'Q',
        show: { sel: '.mo-tool[aria-label^="사각형"], .mo-tool[aria-label^="모양"], .mo-tool[title*="사각형"]' }, done: (s) => s.usedTool('shape'),
      },
      {
        t: '화면에서 끌어 그리기', d: '컴포지션 패널 가운데에서 대각선으로 끌어 사각형을 그리세요. 아무 레이어도 고르지 않은 채 그리면 새 모양 레이어가 생깁니다.',
        why: '모양 레이어는 크기를 키워도 깨지지 않는 벡터 그림입니다. 로고나 도형 애니메이션에 씁니다.',
        show: { sel: '.mo-stage' }, done: (s) => newOf(s, 'shape').length > 0,
      },
      {
        t: '앵커 포인트를 가운데로', d: '레이어 ▸ 변형 ▸ 앵커 포인트를 레이어 내용 가운데에 배치(Ctrl+Alt+Home)를 누르세요. 회전과 크기가 모양의 가운데를 중심으로 일어납니다.',
        path: ['레이어', '변형', '앵커 포인트를 레이어 내용 가운데에 배치'], key: 'Ctrl+Alt+Home', done: (s) => s.did(/앵커/),
      },
      {
        t: '비율 0% → 100%', d: '0초에서 S 키로 비율을 보이게 하고 스톱워치를 켠 뒤 0%로, 15프레임(0:00:00:15)에서 100%로 바꾸세요.',
        key: 'S', done: (s) => newOf(s, 'shape').some((l) => nKeys(s, l, 'transform.scale') >= 2),
      },
      {
        t: '회전 키프레임', d: 'R 키로 회전을 보이게 하고 0초에 스톱워치, 1초에서 회전을 1x+0.0°(한 바퀴)로 바꾸세요.',
        key: 'R', done: (s) => newOf(s, 'shape').some((l) => nKeys(s, l, 'transform.rotation') >= 2),
      },
      {
        t: '튀어나오는 느낌: F9', d: '비율 키프레임을 모두 고르고 F9를 누르세요. 더 통통 튀게 하려면 키프레임 ▸ 키프레임 속도(Ctrl+Shift+K)에서 영향을 높여 봅니다.',
        key: 'F9', done: (s) => newOf(s, 'shape').some((l) => eased(s, l, 'transform.scale') || eased(s, l, 'transform.rotation')),
      },
      playStep,
    ],
  },
  // ------------------------------------------------ layers and comps
  {
    id: 'parent-null', group: '레이어와 컴포지션', title: '상위 지정: 널로 묶어 움직이기', min: 6,
    intro: '여러 레이어를 널 개체에 상위 지정(부모·자식)해 두면 널 하나만 움직여도 모두 함께 움직입니다.',
    setup: (api) => {
      api.comp('연습: 상위 지정');
      api.solid('배경', '#202a36');
      api.shape('rect', '차체', [W / 2, 520], [520, 160], '#e8413c');
      api.shape('ellipse', '바퀴 1', [W / 2 - 170, 620], [130, 130], '#f5f5f5');
      api.shape('ellipse', '바퀴 2', [W / 2 + 170, 620], [130, 130], '#f5f5f5');
      api.time(0);
    },
    steps: [
      {
        t: '널 개체 만들기', d: '레이어 ▸ 새로 만들기 ▸ 널 개체(Ctrl+Alt+Shift+Y)를 누르세요. 화면에 보이지 않는 조종용 레이어가 생깁니다.',
        path: ['레이어', '새로 만들기', '널 개체'], key: 'Ctrl+Alt+Shift+Y', done: (s) => newOf(s, 'null').length > 0,
      },
      {
        t: '널 이름 바꾸기', d: '널 레이어를 고르고 Enter를 누른 뒤 \'자동차 조종\'처럼 알아보기 쉬운 이름을 입력하세요. (휴대폰: \'레이어\' ▸ 레이어 설정)',
        key: 'Enter', done: (s) => newOf(s, 'null').some((l) => !/^널 \d+$/.test(l.name)),
      },
      {
        t: '세 레이어를 널에 상위 지정', d: '차체·바퀴 1·바퀴 2의 \'상위 및 링크\' 열에서 널을 고르세요. 휴대폰은 레이어를 길게 누르거나 \'레이어\' 단추 ▸ 상위 및 링크에서 고릅니다.',
        why: '자식 레이어는 부모의 위치·비율·회전을 따라갑니다. 자기 움직임은 따로 더할 수 있습니다.',
        show: { sel: '.mo-row.layer .mo-parent', phone: { sel: '.mo-mtool', text: '레이어' } },
        done: (s) => { const n = newOf(s, 'null')[0]; return !!n && s.comp.layers.filter((l) => l.parent === n.id).length >= 3; },
      },
      {
        t: '널을 움직여 보기', d: '널을 고르고 P로 위치를 열어 0초와 2초에 키프레임을 만들어 오른쪽으로 옮기세요. 자동차 전체가 따라 움직입니다.',
        done: (s) => newOf(s, 'null').some((l) => nKeys(s, l, 'transform.position') >= 2),
      },
      {
        t: '바퀴만 따로 돌리기', d: '바퀴 1을 고르고 R로 회전을 열어 0초와 2초에 키프레임(예: 2x+0°)을 만드세요. 부모를 따라 가면서 제자리에서 돕니다.',
        done: (s) => nKeys(s, s.layer('바퀴 1'), 'transform.rotation') >= 2 || nKeys(s, s.layer('바퀴 2'), 'transform.rotation') >= 2,
      },
      playStep,
    ],
  },
  {
    id: 'precompose', group: '레이어와 컴포지션', title: '프리컴포즈로 묶기', min: 5,
    intro: '여러 레이어를 컴포지션 하나로 묶는 프리컴포즈를 해 보고, 그 안으로 들어갔다 나오는 방법을 익힙니다.',
    setup: (api) => {
      api.comp('연습: 프리컴포즈');
      api.solid('배경', '#14213d');
      api.shape('ellipse', '원 A', [760, 540], [220, 220], '#fca311');
      api.shape('ellipse', '원 B', [960, 540], [220, 220], '#e5e5e5');
      api.shape('ellipse', '원 C', [1160, 540], [220, 220], '#fca311');
    },
    steps: [
      {
        t: '레이어 세 개 고르기', d: '원 A를 누르고 Shift를 누른 채 원 C를 누르세요(Ctrl+클릭은 하나씩 더하기). 휴대폰: 편집 ▸ 모두 선택 뒤 배경만 Ctrl 없이 빼기 어렵다면, 메뉴 ▸ 편집 ▸ 모두 선택으로 해도 됩니다.',
        done: (s) => s.sel.filter((l) => /^원 /.test(l.name)).length >= 3,
      },
      {
        t: '프리컴포즈', d: '레이어 ▸ 프리컴포즈(Ctrl+Shift+C)를 누르고 이름을 \'원 묶음\'으로 정해 확인하세요.',
        path: ['레이어', '프리컴포즈…'], key: 'Ctrl+Shift+C', why: '레이어가 많아질 때 묶어 두면 한 번에 효과·변형을 줄 수 있고, 같은 묶음을 여러 번 재사용할 수 있습니다.',
        done: (s) => newOf(s, 'precomp').length > 0,
      },
      {
        t: '프리컴포지션 안으로 들어가기', d: '새로 생긴 프리컴포지션 레이어의 이름을 두 번 누르세요. 안쪽 컴포지션이 새 탭으로 열립니다.',
        done: (s) => s.M.ui.compId !== s.base.compId && s.M.comp()?.layers.some((l) => /^원 /.test(l.name)),
      },
      {
        t: '원래 컴포지션으로 돌아오기', d: '타임라인 위의 \'연습: 프리컴포즈\' 탭을 누르세요. (휴대폰: 프로젝트에서 컴포지션을 두 번 누르기)',
        done: (s) => s.M.ui.compId === s.base.compId,
      },
      {
        t: '묶음 전체를 회전', d: '프리컴포지션 레이어를 고르고 R로 회전을 열어 값을 바꿔 보세요. 세 원이 함께 돕니다.',
        done: (s) => newOf(s, 'precomp').some((l) => nKeys(s, l, 'transform.rotation') > 0 || Math.abs(l.props.transform.rotation.value) > 0.5),
      },
    ],
  },
  // ------------------------------------------------ time and output
  {
    id: 'markers-time', group: '시간과 출력', title: '마커와 시간 늘이기', min: 5,
    intro: '음악 박자나 장면 전환 시점을 마커로 표시하고, 레이어 속도를 시간 늘이기로 바꿉니다.',
    setup: (api) => {
      api.comp('연습: 마커');
      api.solid('배경', '#2b2d42');
      api.text('BEAT', [W / 2, H / 2]);
      api.time(1);
    },
    steps: [
      {
        t: '컴포지션 마커 추가', d: '레이어를 아무것도 고르지 않은 채(빈 곳 누르기) 숫자 키패드의 *를 누르세요. 노트북은 Shift+8. 휴대폰은 아래 막대의 \'마커\'.',
        key: '* (숫자 키패드)', path: ['레이어', '마커', '마커 추가'], show: { sel: '.mo-ruler-box', phone: { sel: '.mo-mtool', text: '마커' } }, done: (s) => (s.comp.markers?.length || 0) > s.base.markers,
      },
      {
        t: '마커에 코멘트 쓰기', d: '눈금 위의 마커를 두 번 눌러(휴대폰은 한 번) 마커 설정을 열고 코멘트에 \'박자 1\'을 쓰세요.',
        show: { sel: '.mo-ruler-box .mo-mk' }, done: (s) => (s.comp.markers || []).some((m) => m.comment && !/^\d$/.test(m.comment)),
      },
      {
        t: '레이어 마커', d: 'BEAT 레이어를 고르고 다른 시간에서 *를 누르세요. 레이어 막대 위에 마커가 생기고 레이어와 함께 움직입니다.',
        done: (s) => (s.layer('BEAT')?.markers?.length || 0) > 0,
      },
      {
        t: 'J / K로 마커 사이 이동', d: 'J는 앞의, K는 뒤의 키프레임이나 마커로 시간 표시기를 옮깁니다. 몇 번 눌러 보세요.', key: 'J / K',
      },
      {
        t: '시간 늘이기 200%', d: 'BEAT 레이어를 고른 채 레이어 ▸ 시간 ▸ 시간 늘이기…에서 늘이기 비율을 200으로 바꾸세요. 레이어가 두 배 길어지고 키프레임 사이도 두 배로 벌어집니다.',
        path: ['레이어', '시간', '시간 늘이기…'], done: (s) => (s.layer('BEAT')?.stretch || 1) !== 1,
      },
    ],
  },
  {
    id: 'render', group: '시간과 출력', title: '렌더링 대기열로 내보내기', min: 5,
    intro: '작업 영역을 정하고 렌더링 대기열에 넣어 MP4로 내보낸 뒤, 영상 편집기로 보내 다른 영상과 이어 붙이는 흐름입니다.',
    steps: [
      {
        t: '작업 영역 정하기', d: '내보낼 시작 시간으로 가서 B, 끝 시간으로 가서 N을 누르세요. 타임라인 위쪽 회색 막대(작업 영역)가 그 구간으로 바뀝니다.',
        key: 'B / N', show: { sel: '.mo-workarea' }, done: (s) => !!s.comp && (s.comp.workArea.start !== s.base.wa[0] || s.comp.workArea.end !== s.base.wa[1]),
      },
      {
        t: '렌더링 대기열에 추가', d: '컴포지션 ▸ 렌더링 대기열에 추가(Ctrl+M)를 누르세요. 휴대폰은 위쪽의 \'내보내기\' 단추입니다.',
        path: ['컴포지션', '렌더링 대기열에 추가'], key: 'Ctrl+M', show: { phone: { sel: '.m-export' } }, done: (s) => s.modal(/렌더링 대기열/),
      },
      {
        t: '렌더링 설정과 출력 모듈', d: '렌더링 설정에서 품질·해상도·프레임 속도를, 출력 모듈에서 H.264 (MP4)를 고르세요. 시간 범위는 \'작업 영역만\'.',
        why: '애프터 이펙트처럼 렌더링 설정은 \'어떻게 그릴지\', 출력 모듈은 \'어떤 파일로 담을지\'를 정합니다.',
      },
      {
        t: '렌더링', d: '렌더링 단추를 누르세요. 진행 막대와 남은 시간이 보이고, 끝나면 파일이 저장됩니다.',
        show: { sel: '.modal button.primary', text: '렌더링' }, done: (s) => s.toast(/렌더링 완료/),
      },
      {
        t: '영상 편집기로 보내기', d: '완료된 항목의 \'영상 편집기로 보내기\'를 누르거나 파일 ▸ 영상 편집기로 보내기를 쓰세요. 영상 편집기의 미디어에 들어갑니다 (Adobe Dynamic Link처럼).',
        done: (s) => s.toast(/영상 편집 프로젝트의 미디어/),
      },
    ],
  },
  // ------------------------------------------------ features that other parts of the editor add
  {
    id: 'mask', group: '더 해 보기', title: '마스크로 일부만 보이기', min: 4, needs: () => !!PROP_DEFS['mask.path'],
    intro: '레이어를 고른 채 사각형·타원 도구나 펜 도구로 그리면 모양 레이어 대신 마스크가 생겨, 그 안쪽만 보입니다.',
    setup: (api) => {
      api.comp('연습: 마스크');
      api.solid('그림', '#2a9d8f');
    },
    steps: [
      selectStep('그림'),
      {
        t: '레이어를 고른 채 타원 도구로 그리기', d: 'Q를 두 번 눌러 타원 도구를 고르고, 그림 레이어가 선택된 채 화면에 끌어 그리세요. 마스크 1이 생기고 바깥이 사라집니다. (펜 도구 G로 점을 찍어 그려도 됩니다)',
        key: 'Q', show: { sel: '.mo-stage' }, done: (s) => (s.layer('그림')?.props.masks?.length || 0) > 0,
      },
      {
        t: '마스크 페더', d: 'M을 두 번(MM) 눌러 마스크 속성을 모두 열고 마스크 페더를 80 정도로 올려 가장자리를 부드럽게 하세요.', key: 'MM',
        done: (s) => (s.layer('그림')?.props.masks || []).some((m) => (m.feather?.keys?.length) || (m.feather?.value || [0])[0] > 0),
      },
      {
        t: '마스크 반전', d: '레이어 ▸ 마스크 ▸ 반전(Ctrl+Shift+I)을 누르면 안쪽이 사라지고 바깥이 보입니다.', key: 'Ctrl+Shift+I',
        done: (s) => (s.layer('그림')?.props.masks || []).some((m) => m.inverted),
      },
    ],
  },
  {
    id: 'matte', group: '더 해 보기', title: '트랙 매트: 글자 모양으로 보이기', min: 4, needs: () => renderHooks.compositeLayer.length > 0,
    intro: '위 레이어(글자)의 모양대로만 아래 레이어가 보이게 하는 트랙 매트입니다. 글자 안에 영상이나 색이 보이는 타이틀에 씁니다.',
    setup: (api) => {
      api.comp('연습: 트랙 매트');
      api.solid('배경', '#111111');
      api.solid('색면', '#ff7a00', false);
      api.text('MATTE', [W / 2, H / 2]);
    },
    steps: [
      {
        t: '순서 확인', d: '트랙 매트는 바로 위 레이어를 매트로 씁니다. MATTE 글자가 색면 바로 위에 있는지 보세요. (레이어를 끌어 순서를 바꿉니다)',
      },
      {
        t: '색면에 알파 매트', d: '색면 레이어의 \'트랙 매트\' 열에서 \'알파 매트\'를 고르세요. 휴대폰은 색면을 길게 누르고 트랙 매트 ▸ 알파 매트.',
        path: ['레이어', '트랙 매트'], show: { sel: '.mo-row.layer .c-matte select, .mo-row.layer .c-matte' },
        done: (s) => s.layer('색면')?.matte?.type === 'alpha',
      },
      {
        t: '루마 매트도 해 보기', d: '트랙 매트를 \'루마 매트\'로 바꾸면 매트 레이어의 밝은 곳만 보입니다.', done: (s) => s.layer('색면')?.matte?.type === 'luma',
      },
      playStep,
    ],
  },
  {
    id: 'trim', group: '더 해 보기', title: '패스 트리밍으로 선 그리기', min: 4, needs: () => !!SHAPE_TYPES.trim,
    intro: '모양 레이어의 선이 점점 그려지는 애니메이션(패스 트리밍)입니다. 로고 외곽선이나 밑줄에 자주 씁니다.',
    setup: (api) => {
      api.comp('연습: 패스 트리밍');
      api.solid('배경', '#0b132b');
      api.shape('ellipse', '원 선', [W / 2, H / 2], [500, 500], null, 16);
      api.time(0);
    },
    steps: [
      selectStep('원 선'),
      {
        t: '내용 ▸ 추가 ▸ 패스 트리밍', d: '레이어를 펼쳐 \'내용\' 오른쪽의 \'추가:\' 단추를 누르고 패스 트리밍을 고르세요.',
        show: { sel: '.mo-row.group .mo-add' }, done: (s) => JSON.stringify(s.layer('원 선')?.props.contents || []).includes('"trim"'),
      },
      {
        t: '끝 0% → 100%', d: '패스 트리밍을 펼쳐 0초에서 \'끝\'의 스톱워치를 켜고 0%로, 2초에서 100%로 바꾸세요. 선이 그려집니다.',
        done: (s) => /"end":\{[^}]*"keys":\[\{[^\]]*\},\{/.test(JSON.stringify(s.layer('원 선')?.props.contents || [])),
      },
      playStep,
    ],
  },
  {
    id: 'wiggle', group: '더 해 보기', title: '익스프레션: wiggle로 흔들기', min: 4, needs: () => !!evalHooks.expression,
    intro: '키프레임 없이 식 한 줄로 계속 흔들리는 움직임을 만듭니다.',
    setup: (api) => {
      api.comp('연습: wiggle');
      api.solid('배경', '#222222');
      api.text('흔들흔들', [W / 2, H / 2]);
    },
    steps: [
      selectStep('흔들흔들'),
      {
        t: '위치에 익스프레션 넣기', d: 'P로 위치를 열고 Alt를 누른 채 위치의 스톱워치를 누르세요(애니메이션 ▸ 표현식 추가, Alt+Shift+=). 식 칸에 wiggle(3, 40) 을 입력하고 바깥을 누릅니다. 1초에 3번, 40픽셀만큼 흔들립니다.',
        key: 'Alt+클릭 (스톱워치)', done: (s) => /wiggle/.test(s.layer('흔들흔들')?.props.transform.position.expr?.text || ''),
      },
      playStep,
    ],
  },
];
