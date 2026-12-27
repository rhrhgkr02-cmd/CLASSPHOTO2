/* =========================================================
   PHOTO BOOTH ✦ 학생용 스크립트 (script.js)
   ---------------------------------------------------------
   흐름: HOME(학생/선생님 선택) → 입장 코드 → 1 프레임 → 2 촬영(8장) → 3 확인/비교 → 4 고르기
         → 5 보정 → 6 꾸미기 → 7 전송
   * 미리보기와 최종 PNG는 '같은 Canvas 렌더러(renderFrame)'로 그립니다.
     그래서 화면에서 본 모습 = 인쇄되는 모습 입니다.
   ========================================================= */

/* ---------- 0. 기본 설정 ---------- */
import { backend, MODE, errorText, outbox } from './backend.js';
import { initTeacher, enterTeacherLogin, enterTeacher, leaveTeacher, googleReturn } from './admin.js';
let phoneSession = false;   // 휴대폰에서 시작했는지 (휴대폰 UI 적용)
const SHOTS_PER_SET = 8;     // 한 세트 촬영 장수
const COUNTDOWN_SEC = 8;     // 컷마다 카운트다운(초)
const EXPORT_SCALE = 1;      // 최종 PNG 배율 (1 = 300dpi 인쇄 품질. 2로 올리면 더 선명하지만 전송이 느려짐)
const MAX_CAPTURE_SIDE = 1920;
const SAVE_ONLY = !!window.PHOTOBOOTH_CONFIG?.SAVE_ONLY;   // true면 선생님께 보내기 없이 PNG/PDF 저장만 (config.js에서 설정)
const MAX_COPIES = Math.max(1, Math.min(10, Number(window.PHOTOBOOTH_CONFIG?.MAX_COPIES) || 4)); // 학생이 고를 수 있는 인쇄 장수 상한 (config.js에서 조정)
const JPEG_QUALITY = 0.93;   // 서버로 보낼 때 JPG 품질 (0.9~0.95 권장)

/* ---------- 1. 레이아웃 정의 (단위: 300dpi 기준 px) ----------
   slots 배열의 순서 = 학생이 클릭한 순서가 들어가는 순서
   2x2: [왼쪽 위, 오른쪽 위, 왼쪽 아래, 오른쪽 아래] / 세로형: 위→아래  */
function buildStrip(id, name, sub, cuts) {
  const W = 600, side = 44, top = 60, pw = 512, ph = 360, gap = 20, capH = 240;
  const slots = [];
  for (let i = 0; i < cuts; i++) slots.push({ x: side, y: top + i * (ph + gap), w: pw, h: ph });
  const last = slots[cuts - 1];
  const capY = last.y + last.h;
  return { id, name, sub, cuts, kind: 'strip', w: W, h: capY + capH, side, gap, slots,
    header: null, caption: { x: 0, y: capY, w: W, h: capH } };
}
function buildPostcard() {
  const W = 1200, H = 1800, side = 56, gap = 28, top = 190, pw = 530, ph = 690;
  const slots = [
    { x: side, y: top, w: pw, h: ph },                         // 1 왼쪽 위
    { x: side + pw + gap, y: top, w: pw, h: ph },              // 2 오른쪽 위
    { x: side, y: top + ph + gap, w: pw, h: ph },              // 3 왼쪽 아래
    { x: side + pw + gap, y: top + ph + gap, w: pw, h: ph }    // 4 오른쪽 아래
  ];
  const capY = top + ph * 2 + gap;
  return { id: 'postcard', name: '엽서형 4컷', sub: '4×6 inch · 2×2 그리드', cuts: 4, kind: 'grid',
    w: W, h: H, side, gap, slots, header: { x: 0, y: 0, w: W, h: top }, caption: { x: 0, y: capY, w: W, h: H - capY } };
}
/* 그림 프레임(제미나이 원본 시트에서 자른 것). 좌표는 원본 픽셀 기준, 출력은 3배 */
const IMG_FRAMES = {
  redbow4: { name: '빨간 리본 4컷', sub: '2×2 그리드 · 크리스마스', cuts: 4, kind: '4p', file: 'assets/redbow4', w: 300, h: 406,
    slots: [{ x: 29, y: 51, w: 112, h: 150 }, { x: 155, y: 51, w: 111, h: 150 }, { x: 29, y: 216, w: 112, h: 149 }, { x: 155, y: 216, w: 111, h: 149 }],
    pieces: [[-41, -19, 252, 290], [85, -19, 251, 290], [-41, 146, 252, 289], [85, 146, 251, 289]] },
  xmas_4v_holidays: { name: '크리스마스 1', sub: '4컷 세로 · 특별 프레임', cuts: 4, kind: '4v', file: 'assets/xmas_4v_holidays', w: 320, h: 960, scale: 2, transparent: true, special: true,
    slots: [{ x: 28, y: 55, w: 266, h: 211 }, { x: 28, y: 279, w: 266, h: 208 }, { x: 27, y: 501, w: 267, h: 207 }, { x: 27, y: 722, w: 267, h: 212 }],
    pieces: [[0, 15, 320, 291], [0, 239, 320, 288], [0, 461, 320, 287], [0, 682, 320, 278]] },
  xmas_4v_winter: { name: '크리스마스 2', sub: '4컷 세로 · 특별 프레임', cuts: 4, kind: '4v', file: 'assets/xmas_4v_winter', w: 320, h: 960, scale: 2, transparent: true, special: true,
    slots: [{ x: 25, y: 55, w: 269, h: 213 }, { x: 25, y: 278, w: 269, h: 211 }, { x: 25, y: 500, w: 269, h: 213 }, { x: 25, y: 722, w: 269, h: 210 }],
    pieces: [[0, 15, 320, 293], [0, 238, 320, 291], [0, 460, 320, 293], [0, 682, 320, 278]] },
  xmas_4v_bright: { name: '크리스마스 3', sub: '4컷 세로 · 특별 프레임', cuts: 4, kind: '4v', file: 'assets/xmas_4v_bright', w: 319, h: 960, scale: 2, transparent: true, special: true,
    slots: [{ x: 27, y: 55, w: 266, h: 213 }, { x: 27, y: 278, w: 266, h: 213 }, { x: 27, y: 505, w: 266, h: 207 }, { x: 27, y: 721, w: 266, h: 213 }],
    pieces: [[0, 15, 319, 293], [0, 238, 319, 293], [0, 465, 319, 287], [0, 681, 319, 279]] },
  xmas_4v_festive: { name: '크리스마스 4', sub: '4컷 세로 · 특별 프레임', cuts: 4, kind: '4v', file: 'assets/xmas_4v_festive', w: 320, h: 960, scale: 2, transparent: true, special: true,
    slots: [{ x: 26, y: 55, w: 268, h: 213 }, { x: 26, y: 278, w: 268, h: 213 }, { x: 26, y: 501, w: 268, h: 212 }, { x: 26, y: 722, w: 269, h: 213 }],
    pieces: [[0, 15, 320, 293], [0, 238, 320, 293], [0, 461, 320, 292], [0, 682, 320, 278]] },
  xmas_4v_cheer: { name: '크리스마스 5', sub: '4컷 세로 · 특별 프레임', cuts: 4, kind: '4v', file: 'assets/xmas_4v_cheer', w: 320, h: 960, scale: 2, transparent: true, special: true,
    slots: [{ x: 26, y: 55, w: 269, h: 213 }, { x: 26, y: 278, w: 269, h: 213 }, { x: 26, y: 500, w: 269, h: 213 }, { x: 26, y: 722, w: 269, h: 213 }],
    pieces: [[0, 15, 320, 293], [0, 238, 320, 293], [0, 460, 320, 293], [0, 682, 320, 278]] },
  xmas_3_blue: { name: '크리스마스 1', sub: '3컷 · 특별 프레임', cuts: 3, kind: '3', file: 'assets/xmas_3_blue', w: 321, h: 960, scale: 2, transparent: true, special: true,
    slots: [{ x: 34, y: 152, w: 253, h: 164 }, { x: 34, y: 338, w: 253, h: 164 }, { x: 46, y: 537, w: 230, h: 142 }],
    pieces: [[0, 112, 321, 244], [0, 298, 321, 244], [6, 497, 310, 222]] },
  xmas_3_dogtree: { name: '크리스마스 2', sub: '3컷 · 특별 프레임', cuts: 3, kind: '3', file: 'assets/xmas_3_dogtree', w: 370, h: 960, scale: 2, transparent: true, special: true,
    slots: [{ x: 39, y: 158, w: 294, h: 198 }, { x: 39, y: 405, w: 293, h: 199 }, { x: 39, y: 656, w: 293, h: 197 }],
    pieces: [[0, 118, 370, 278], [0, 365, 370, 279], [0, 616, 370, 277]] },
  xmas_3_redtree: { name: '크리스마스 3', sub: '3컷 · 특별 프레임', cuts: 3, kind: '3', file: 'assets/xmas_3_redtree', w: 322, h: 960, scale: 2, transparent: true, special: true,
    slots: [{ x: 35, y: 152, w: 253, h: 164 }, { x: 35, y: 339, w: 253, h: 164 }, { x: 46, y: 537, w: 230, h: 143 }],
    pieces: [[0, 112, 322, 244], [0, 299, 322, 244], [6, 497, 310, 223]] },
  xmas_2_dogs: { name: '크리스마스 1', sub: '2컷 · 특별 프레임', cuts: 2, kind: '2', file: 'assets/xmas_2_dogs', w: 435, h: 960, scale: 2, transparent: true, special: true,
    slots: [{ x: 49, y: 213, w: 339, h: 279 }, { x: 48, y: 555, w: 340, h: 278 }],
    pieces: [[9, 173, 419, 359], [8, 515, 420, 358]] },
  xmas_4p_dogs: { name: '크리스마스 1', sub: '4컷 엽서형 · 특별 프레임', cuts: 4, kind: '4p', file: 'assets/xmas_4p_dogs', w: 634, h: 960, scale: 2, transparent: true, special: true,
    slots: [{ x: 332, y: 167, w: 257, h: 339 }, { x: 45, y: 169, w: 258, h: 338 }, { x: 45, y: 537, w: 257, h: 338 }, { x: 332, y: 537, w: 257, h: 338 }],
    pieces: [[292, 127, 337, 419], [5, 129, 338, 418], [5, 497, 337, 418], [292, 497, 337, 418]] },
  xmas_2_a: { name: '크리스마스 2', sub: '2컷 · 특별 프레임', cuts: 2, kind: '2', file: 'assets/xmas_2_a', w: 574, h: 960, scale: 2, transparent: true, special: true,
    slots: [{ x: 58, y: 163, w: 461, h: 312 }, { x: 58, y: 508, w: 461, h: 309 }],
    pieces: [[18, 123, 541, 392], [18, 468, 541, 389]] },
  xmas_2_b: { name: '크리스마스 3', sub: '2컷 · 특별 프레임', cuts: 2, kind: '2', file: 'assets/xmas_2_b', w: 574, h: 960, scale: 2, transparent: true, special: true,
    slots: [{ x: 58, y: 163, w: 461, h: 312 }, { x: 58, y: 508, w: 461, h: 309 }],
    pieces: [[18, 123, 541, 392], [18, 468, 541, 389]] },
  xmas_2_c: { name: '크리스마스 4', sub: '2컷 · 특별 프레임', cuts: 2, kind: '2', file: 'assets/xmas_2_c', w: 574, h: 960, scale: 2, transparent: true, special: true,
    slots: [{ x: 63, y: 168, w: 450, h: 298 }, { x: 63, y: 510, w: 450, h: 301 }],
    pieces: [[23, 128, 530, 378], [23, 470, 530, 381]] },
  xmas_3_a: { name: '크리스마스 4', sub: '3컷 · 특별 프레임', cuts: 3, kind: '3', file: 'assets/xmas_3_a', w: 424, h: 960, scale: 2, transparent: true, special: true,
    slots: [{ x: 43, y: 120, w: 340, h: 228 }, { x: 45, y: 373, w: 338, h: 230 }, { x: 43, y: 626, w: 340, h: 228 }],
    pieces: [[3, 80, 420, 308], [5, 333, 418, 310], [3, 586, 420, 308]] },
  xmas_3_b: { name: '크리스마스 5', sub: '3컷 · 특별 프레임', cuts: 3, kind: '3', file: 'assets/xmas_3_b', w: 426, h: 960, scale: 2, transparent: true, special: true,
    slots: [{ x: 45, y: 122, w: 339, h: 227 }, { x: 45, y: 373, w: 339, h: 227 }, { x: 45, y: 625, w: 339, h: 227 }],
    pieces: [[5, 82, 419, 307], [5, 333, 419, 307], [5, 585, 419, 307]] },
  xmas_3_c: { name: '크리스마스 6', sub: '3컷 · 특별 프레임', cuts: 3, kind: '3', file: 'assets/xmas_3_c', w: 424, h: 960, scale: 2, transparent: true, special: true,
    slots: [{ x: 43, y: 120, w: 340, h: 230 }, { x: 43, y: 373, w: 340, h: 228 }, { x: 43, y: 624, w: 340, h: 230 }],
    pieces: [[3, 80, 420, 310], [3, 333, 420, 308], [3, 584, 420, 310]] },
  xmas_4p_a: { name: '크리스마스 2', sub: '4컷 엽서형 · 특별 프레임', cuts: 4, kind: '4p', file: 'assets/xmas_4p_a', w: 710, h: 960, scale: 2, transparent: true, special: true,
    slots: [{ x: 69, y: 121, w: 274, h: 364 }, { x: 369, y: 121, w: 272, h: 364 }, { x: 69, y: 512, w: 274, h: 367 }, { x: 369, y: 512, w: 272, h: 367 }],
    pieces: [[29, 81, 354, 444], [329, 81, 352, 444], [29, 472, 354, 447], [329, 472, 352, 447]] },
  xmas_4p_b: { name: '크리스마스 3', sub: '4컷 엽서형 · 특별 프레임', cuts: 4, kind: '4p', file: 'assets/xmas_4p_b', w: 708, h: 960, scale: 2, transparent: true, special: true,
    slots: [{ x: 71, y: 124, w: 271, h: 366 }, { x: 368, y: 124, w: 273, h: 364 }, { x: 71, y: 513, w: 271, h: 366 }, { x: 368, y: 513, w: 273, h: 366 }],
    pieces: [[31, 84, 351, 446], [328, 84, 353, 444], [31, 473, 351, 446], [328, 473, 353, 446]] },
  xmas_4p_c: { name: '크리스마스 4', sub: '4컷 엽서형 · 특별 프레임', cuts: 4, kind: '4p', file: 'assets/xmas_4p_c', w: 710, h: 960, scale: 2, transparent: true, special: true,
    slots: [{ x: 71, y: 119, w: 274, h: 369 }, { x: 369, y: 119, w: 274, h: 369 }, { x: 71, y: 512, w: 274, h: 367 }, { x: 369, y: 512, w: 274, h: 367 }],
    pieces: [[31, 79, 354, 449], [329, 79, 354, 449], [31, 472, 354, 447], [329, 472, 354, 447]] },
  nrm_4p_daily_a: { name: '노말 1', sub: '4컷 엽서형 · 특별 프레임', cuts: 4, kind: '4p', group: 'normal', file: 'assets/nrm_4p_daily_a', w: 656, h: 960, scale: 2, transparent: true, special: true,
    slots: [{ x: 45, y: 100, w: 271, h: 401 }, { x: 343, y: 99, w: 271, h: 401 }, { x: 45, y: 528, w: 271, h: 401 }, { x: 343, y: 528, w: 271, h: 401 }],
    pieces: [[5, 60, 351, 481], [303, 59, 351, 481], [5, 488, 351, 472], [303, 488, 351, 472]] },
  nrm_4v_daily: { name: '노말 2', sub: '4컷 세로 · 특별 프레임', cuts: 4, kind: '4v', group: 'normal', file: 'assets/nrm_4v_daily', w: 352, h: 960, scale: 2, transparent: true, special: true,
    slots: [{ x: 39, y: 108, w: 280, h: 177 }, { x: 39, y: 299, w: 280, h: 175 }, { x: 39, y: 489, w: 280, h: 175 }, { x: 39, y: 678, w: 280, h: 175 }],
    pieces: [[0, 68, 352, 257], [0, 259, 352, 255], [0, 449, 352, 255], [0, 638, 352, 255]] },
  nrm_4p_daily_b: { name: '노말 3', sub: '4컷 엽서형 · 특별 프레임', cuts: 4, kind: '4p', group: 'normal', file: 'assets/nrm_4p_daily_b', w: 656, h: 960, scale: 2, transparent: true, special: true,
    slots: [{ x: 343, y: 99, w: 271, h: 402 }, { x: 45, y: 100, w: 271, h: 401 }, { x: 45, y: 527, w: 271, h: 403 }, { x: 343, y: 528, w: 271, h: 401 }],
    pieces: [[303, 59, 351, 482], [5, 60, 351, 481], [5, 487, 351, 473], [303, 488, 351, 472]] },
  nrm_4p_tea: { name: '노말 4', sub: '4컷 엽서형 · 특별 프레임', cuts: 4, kind: '4p', group: 'normal', file: 'assets/nrm_4p_tea', w: 656, h: 960, scale: 2, transparent: true, special: true,
    slots: [{ x: 44, y: 99, w: 271, h: 402 }, { x: 343, y: 99, w: 271, h: 402 }, { x: 45, y: 528, w: 271, h: 377 }, { x: 343, y: 528, w: 271, h: 377 }],
    pieces: [[4, 59, 351, 482], [303, 59, 351, 482], [5, 488, 351, 457], [303, 488, 351, 457]] },
  /* 졸업식: 조각 그림(_piece)은 따로 두지 않고 프레임에서 바로 잘라 씀. fields = 이름·날짜를 적는 줄의 위치 */
  grad_2_cert: { name: '졸업 증서', sub: '2컷 · 졸업식 · 글자 입력', cuts: 2, kind: '2', group: 'grad', file: 'assets/grad_2_cert', ext: '_frame.webp', w: 467, h: 1280, scale: 1.5, transparent: true, special: true,
    slots: [{ x: 66, y: 170, w: 335, h: 425 }, { x: 66, y: 622, w: 335, h: 425 }],
    fields: [{ key: 'name', x: 141, w: 167, y: 1105 }, { key: 'date', x: 130, w: 154, y: 1147 }] },
  grad_2_coral: { name: '코랄 꽃', sub: '2컷 · 졸업식', cuts: 2, kind: '2', group: 'grad', file: 'assets/grad_2_coral', ext: '_frame.webp', w: 520, h: 1280, scale: 1.5, transparent: true, special: true,
    slots: [{ x: 51, y: 55, w: 418, h: 532 }, { x: 51, y: 618, w: 418, h: 531 }] },
  grad_2_pink: { name: '핑크 스케치', sub: '2컷 · 졸업식', cuts: 2, kind: '2', group: 'grad', file: 'assets/grad_2_pink', ext: '_frame.webp', w: 487, h: 1280, scale: 1.5, transparent: true, special: true,
    slots: [{ x: 65, y: 96, w: 357, h: 487 }, { x: 65, y: 627, w: 357, h: 487 }] },
  grad_2_blue: { name: '하늘 스케치', sub: '2컷 · 졸업식', cuts: 2, kind: '2', group: 'grad', file: 'assets/grad_2_blue', ext: '_frame.webp', w: 543, h: 1280, scale: 1.5, transparent: true, special: true,
    slots: [{ x: 52, y: 76, w: 438, h: 506 }, { x: 52, y: 617, w: 438, h: 504 }] },
  grad_2_cream: { name: '아이보리 스케치', sub: '2컷 · 졸업식', cuts: 2, kind: '2', group: 'grad', file: 'assets/grad_2_cream', ext: '_frame.webp', w: 543, h: 1280, scale: 1.5, transparent: true, special: true,
    slots: [{ x: 52, y: 76, w: 438, h: 506 }, { x: 52, y: 617, w: 438, h: 504 }] },
  grad_2_doodle: { name: '손그림', sub: '2컷 · 졸업식', cuts: 2, kind: '2', group: 'grad', file: 'assets/grad_2_doodle', ext: '_frame.webp', w: 612, h: 1280, scale: 1.5, transparent: true, special: true,
    slots: [{ x: 50, y: 50, w: 512, h: 512 }, { x: 50, y: 665, w: 512, h: 511 }] },
  grad_3_cert: { name: '졸업 증서', sub: '3컷 · 졸업식 · 글자 입력', cuts: 3, kind: '3', group: 'grad', file: 'assets/grad_3_cert', ext: '_frame.webp', w: 462, h: 1280, scale: 1.5, transparent: true, special: true,
    slots: [{ x: 65, y: 177, w: 333, h: 279 }, { x: 65, y: 480, w: 333, h: 279 }, { x: 65, y: 783, w: 333, h: 279 }],
    fields: [{ key: 'date', x: 267, w: 128, y: 1167 }] },
  grad_3_coral: { name: '코랄 꽃', sub: '3컷 · 졸업식', cuts: 3, kind: '3', group: 'grad', file: 'assets/grad_3_coral', ext: '_frame.webp', w: 520, h: 1280, scale: 1.5, transparent: true, special: true,
    slots: [{ x: 51, y: 46, w: 419, h: 319 }, { x: 51, y: 394, w: 419, h: 319 }, { x: 51, y: 742, w: 419, h: 319 }] },
  grad_3_pink: { name: '핑크 스케치', sub: '3컷 · 졸업식', cuts: 3, kind: '3', group: 'grad', file: 'assets/grad_3_pink', ext: '_frame.webp', w: 488, h: 1280, scale: 1.5, transparent: true, special: true,
    slots: [{ x: 64, y: 95, w: 360, h: 311 }, { x: 64, y: 449, w: 360, h: 311 }, { x: 64, y: 803, w: 360, h: 311 }] },
  grad_3_blue: { name: '하늘 스케치', sub: '3컷 · 졸업식', cuts: 3, kind: '3', group: 'grad', file: 'assets/grad_3_blue', ext: '_frame.webp', w: 543, h: 1280, scale: 1.5, transparent: true, special: true,
    slots: [{ x: 52, y: 76, w: 439, h: 326 }, { x: 52, y: 436, w: 439, h: 326 }, { x: 52, y: 795, w: 439, h: 326 }] },
  grad_3_cream: { name: '아이보리 스케치', sub: '3컷 · 졸업식', cuts: 3, kind: '3', group: 'grad', file: 'assets/grad_3_cream', ext: '_frame.webp', w: 544, h: 1280, scale: 1.5, transparent: true, special: true,
    slots: [{ x: 53, y: 75, w: 439, h: 326 }, { x: 53, y: 435, w: 439, h: 326 }, { x: 53, y: 795, w: 439, h: 326 }] },
  grad_3_doodle: { name: '손그림', sub: '3컷 · 졸업식', cuts: 3, kind: '3', group: 'grad', file: 'assets/grad_3_doodle', ext: '_frame.webp', w: 612, h: 1280, scale: 1.5, transparent: true, special: true,
    slots: [{ x: 53, y: 52, w: 508, h: 340 }, { x: 53, y: 442, w: 508, h: 340 }, { x: 53, y: 832, w: 508, h: 341 }] },
  grad_4v_cert: { name: '졸업 증서', sub: '4컷 세로 · 졸업식 · 글자 입력', cuts: 4, kind: '4v', group: 'grad', file: 'assets/grad_4v_cert', ext: '_frame.webp', w: 454, h: 1280, scale: 1.5, transparent: true, special: true,
    slots: [{ x: 61, y: 142, w: 331, h: 227 }, { x: 61, y: 390, w: 331, h: 227 }, { x: 61, y: 638, w: 331, h: 227 }, { x: 61, y: 886, w: 331, h: 227 }],
    fields: [{ key: 'name', x: 256, w: 136, y: 1179 }] },
  grad_4v_coral: { name: '코랄 꽃', sub: '4컷 세로 · 졸업식', cuts: 4, kind: '4v', group: 'grad', file: 'assets/grad_4v_coral', ext: '_frame.webp', w: 520, h: 1280, scale: 1.5, transparent: true, special: true,
    slots: [{ x: 61, y: 45, w: 399, h: 257 }, { x: 61, y: 326, w: 399, h: 257 }, { x: 61, y: 608, w: 399, h: 257 }, { x: 61, y: 889, w: 399, h: 257 }] },
  grad_4v_pink: { name: '핑크 스케치', sub: '4컷 세로 · 졸업식', cuts: 4, kind: '4v', group: 'grad', file: 'assets/grad_4v_pink', ext: '_frame.webp', w: 487, h: 1280, scale: 1.5, transparent: true, special: true,
    slots: [{ x: 65, y: 75, w: 357, h: 239 }, { x: 65, y: 348, w: 357, h: 238 }, { x: 65, y: 620, w: 357, h: 239 }, { x: 65, y: 893, w: 357, h: 239 }] },
  grad_4v_blue: { name: '하늘 스케치', sub: '4컷 세로 · 졸업식', cuts: 4, kind: '4v', group: 'grad', file: 'assets/grad_4v_blue', ext: '_frame.webp', w: 543, h: 1280, scale: 1.5, transparent: true, special: true,
    slots: [{ x: 53, y: 66, w: 438, h: 250 }, { x: 53, y: 338, w: 438, h: 250 }, { x: 53, y: 610, w: 438, h: 250 }, { x: 53, y: 882, w: 438, h: 251 }] },
  grad_4v_cream: { name: '아이보리 스케치', sub: '4컷 세로 · 졸업식', cuts: 4, kind: '4v', group: 'grad', file: 'assets/grad_4v_cream', ext: '_frame.webp', w: 544, h: 1280, scale: 1.5, transparent: true, special: true,
    slots: [{ x: 53, y: 65, w: 439, h: 250 }, { x: 53, y: 337, w: 439, h: 250 }, { x: 53, y: 610, w: 439, h: 250 }, { x: 53, y: 882, w: 439, h: 250 }] },
  grad_4v_doodle: { name: '손그림', sub: '4컷 세로 · 졸업식', cuts: 4, kind: '4v', group: 'grad', file: 'assets/grad_4v_doodle', ext: '_frame.webp', w: 438, h: 1280, scale: 1.5, transparent: true, special: true,
    slots: [{ x: 31, y: 32, w: 375, h: 272 }, { x: 31, y: 323, w: 375, h: 273 }, { x: 31, y: 615, w: 375, h: 273 }, { x: 31, y: 907, w: 375, h: 273 }] },
  grad_4v_navy: { name: '네이비 파티', sub: '4컷 세로 · 졸업식', cuts: 4, kind: '4v', group: 'grad', file: 'assets/grad_4v_navy', ext: '_frame.webp', w: 413, h: 1280, scale: 1.5, transparent: true, special: true,
    slots: [{ x: 29, y: 31, w: 356, h: 250 }, { x: 29, y: 304, w: 356, h: 250 }, { x: 29, y: 577, w: 356, h: 250 }, { x: 29, y: 850, w: 356, h: 250 }] },
  grad_4p_cert: { name: '졸업 증서', sub: '4컷 엽서형 · 졸업식 · 글자 입력', cuts: 4, kind: '4p', group: 'grad', file: 'assets/grad_4p_cert', ext: '_frame.webp', w: 855, h: 1280, scale: 1.5, transparent: true, special: true,
    slots: [{ x: 83, y: 192, w: 334, h: 402 }, { x: 439, y: 192, w: 334, h: 402 }, { x: 83, y: 616, w: 334, h: 401 }, { x: 439, y: 616, w: 334, h: 401 }],
    fields: [{ key: 'name', x: 204, w: 248, y: 1087 }, { key: 'date', x: 190, w: 262, y: 1140 }, { key: 'no', x: 160, w: 292, y: 1192 }] },
  grad_4p_coral: { name: '코랄 꽃', sub: '4컷 엽서형 · 졸업식', cuts: 4, kind: '4p', group: 'grad', file: 'assets/grad_4p_coral', ext: '_frame.webp', w: 834, h: 1280, scale: 1.5, transparent: true, special: true,
    slots: [{ x: 67, y: 155, w: 340, h: 471 }, { x: 428, y: 155, w: 341, h: 471 }, { x: 67, y: 648, w: 340, h: 470 }, { x: 428, y: 648, w: 341, h: 470 }] },
  grad_4p_pink: { name: '핑크 스케치', sub: '4컷 엽서형 · 졸업식', cuts: 4, kind: '4p', group: 'grad', file: 'assets/grad_4p_pink', ext: '_frame.webp', w: 853, h: 1280, scale: 1.5, transparent: true, special: true,
    slots: [{ x: 76, y: 118, w: 329, h: 477 }, { x: 448, y: 118, w: 329, h: 477 }, { x: 76, y: 639, w: 329, h: 476 }, { x: 448, y: 639, w: 329, h: 476 }] },
  grad_4p_blue: { name: '하늘 스케치', sub: '4컷 엽서형 · 졸업식', cuts: 4, kind: '4p', group: 'grad', file: 'assets/grad_4p_blue', ext: '_frame.webp', w: 876, h: 1280, scale: 1.5, transparent: true, special: true,
    slots: [{ x: 66, y: 96, w: 362, h: 490 }, { x: 450, y: 96, w: 362, h: 490 }, { x: 66, y: 609, w: 362, h: 489 }, { x: 450, y: 609, w: 362, h: 489 }] },
  grad_4p_cream: { name: '아이보리 스케치', sub: '4컷 엽서형 · 졸업식', cuts: 4, kind: '4p', group: 'grad', file: 'assets/grad_4p_cream', ext: '_frame.webp', w: 875, h: 1280, scale: 1.5, transparent: true, special: true,
    slots: [{ x: 65, y: 96, w: 362, h: 489 }, { x: 449, y: 96, w: 362, h: 489 }, { x: 65, y: 609, w: 362, h: 489 }, { x: 449, y: 609, w: 362, h: 489 }] },
  grad_4p_doodle: { name: '손그림', sub: '4컷 엽서형 · 졸업식', cuts: 4, kind: '4p', group: 'grad', file: 'assets/grad_4p_doodle', ext: '_frame.webp', w: 858, h: 1280, scale: 1.5, transparent: true, special: true,
    slots: [{ x: 45, y: 196, w: 377, h: 413 }, { x: 436, y: 196, w: 377, h: 413 }, { x: 45, y: 623, w: 377, h: 413 }, { x: 436, y: 623, w: 377, h: 413 }] },
};
const IMG_SCALE = 3;
function buildImageLayout(id) {
  const f = IMG_FRAMES[id], S = f.scale || IMG_SCALE, M = Math.round(f.h * .042);
  // 조각 위치가 없으면 칸 둘레로 조금 넓힌 영역을 사용 (프레임 밖으로는 나가지 않게)
  const pieces = f.pieces || f.slots.map(s => { const x = Math.max(0, s.x - M), y = Math.max(0, s.y - M); return [x, y, Math.min(f.w, s.x + s.w + M) - x, Math.min(f.h, s.y + s.h + M) - y]; });
  return { id, name: f.name, sub: f.sub, cuts: f.cuts, kind: 'image', image: f.file, w: f.w * S, h: f.h * S, side: 0, gap: 0,
    slots: f.slots.map(s => ({ x: s.x * S, y: s.y * S, w: s.w * S, h: s.h * S })), header: null, caption: null,
    transparent: !!f.transparent, special: !!f.special, pieces: pieces.map(p => p.map(v => v * S)), cutPieces: !f.pieces, scale: S,
    fields: (f.fields || []).map(d => ({ key: d.key, x: d.x * S, y: d.y * S, w: d.w * S })) };
}
/* 컷 유형: 2컷 · 3컷 · 4컷 세로(4v) · 4컷 엽서형(4p). 2컷은 아직 프레임이 없어서 '준비 중'으로 보여요 */
const KINDS = [
  { id: '2', name: '2컷', sub: '세로 스트립 2컷', cuts: 2, ref: 'strip2' },
  { id: '3', name: '3컷', sub: '미니 3컷', cuts: 3, ref: 'mini3' },
  { id: '4v', name: '4컷 세로', sub: '세로 스트립형', cuts: 4, ref: 'strip4' },
  { id: '4p', name: '4컷 엽서형', sub: '2×2 그리드 엽서', cuts: 4, ref: 'postcard' }
];
const kindById = id => KINDS.find(k => k.id === id);
const LAYOUTS = {
  strip2: { ...buildStrip('strip2', '세로 2컷', '2×4 inch · 클래식 스트립', 2), kindId: '2' },
  strip4: { ...buildStrip('strip4', '세로 4컷', '2×6 inch · 클래식 스트립', 4), kindId: '4v' },
  postcard: { ...buildPostcard(), kindId: '4p' },
  mini3: { ...buildStrip('mini3', '미니 3컷', '2×4.7 inch · 컴팩트', 3), kindId: '3' },
  redbow4: { ...buildImageLayout('redbow4'), kindId: '4p', special: true, group: 'xmas' }
};
for (const id of Object.keys(IMG_FRAMES)) if (IMG_FRAMES[id].special) LAYOUTS[id] = { ...buildImageLayout(id), kindId: IMG_FRAMES[id].kind, group: IMG_FRAMES[id].group || 'xmas' };

/* ---------- 2. 꾸미기 옵션 ---------- */
const COLORS = [
  { name: '화이트', hex: '#FFFFFF' }, { name: '블랙', hex: '#1E1E22' },
  { name: '파스텔 핑크', hex: '#F8D3E0' }, { name: '스카이블루', hex: '#CFE8F8' },
  { name: '크림 옐로우', hex: '#FBF1CF' }, { name: '라벤더', hex: '#E3DAF5' },
  { name: '민트', hex: '#D5F0E3' }, { name: '실버', hex: '#E4E5EA' },
  { name: '빈티지 페이퍼', hex: '#E9DCC0' }, { name: '차콜', hex: '#3A3A42' }
];
const FONTS = [
  { id: 'Nanum Pen Script', label: '손글씨', weight: 400, scale: 1.35 },
  { id: 'Jua', label: '둥근체', weight: 400, scale: 1.0 },
  { id: 'Gothic A1', label: '고딕', weight: 700, scale: 0.95 },
  { id: 'Nanum Myeongjo', label: '명조', weight: 700, scale: 0.95 },
  { id: 'Gaegu', label: '말랑체', weight: 700, scale: 1.15 }
];
const fontById = id => FONTS.find(f => f.id === id) || FONTS[1];

/* ---------- 3. 상태 (State) ----------
   ⚠️ 모든 사진 데이터는 여기에만 존재합니다. resetAll()로 완전히 비웁니다. */
/* [수채화 느낌 적용하기] 버튼이 맞춰 주는 값 */
const WATERCOLOR = { brightness: 15, saturation: -15, contrast: -20 };
const DEFAULT_ADJUST = () => ({ soft: false, mono: false, brightness: 0, saturation: 0, contrast: 0 });
const DEFAULT_DECO = () => ({ style: 'classic', color: '#FFFFFF', text: '', font: 'Jua' });
const MAX_STICKERS = 20;
const state = {
  screen: 'home',
  kindId: null,        // 컷 유형 ('2' | '3' | '4v' | '4p')
  layoutId: null,
  setA: null,          // 첫 촬영 8장
  setB: null,          // 다시 찍은 8장
  retakeUsed: false,   // 다시 찍기 1회 사용 여부
  shootingFor: 'A',    // 지금 촬영 중인 세트
  compareChoice: null, // 비교 화면에서 고른 세트 'A' | 'B'
  confirmed: null,     // 최종 확정된 8장
  selection: [],       // 고른 사진 인덱스 (클릭 순서 = 슬롯 순서)
  adjust: DEFAULT_ADJUST(),
  deco: DEFAULT_DECO(),
  fields: { name: '', date: '', no: '' },   // 졸업 증서에 적는 글자 (시작할 때 날짜는 오늘로 채움)
  stickers: [],        // [{ id, type, x, y, size, rot }] (프레임 좌표)
  copies: 1,           // 학생이 고른 인쇄 장수
  finalBlob: null, finalUrl: null,
  sending: false, sent: false,
  sendUid: null        // 보관함에 넣은 사진의 고유 번호 (다시 보내도 한 장만 저장되게 함)
};
const layout = () => LAYOUTS[state.layoutId] || LAYOUTS.strip4;

/* 입장 코드: 이 기기에 기억 (코드 만료 시각까지) */
const codeStore = {
  get() { try { const c = JSON.parse(localStorage.getItem('cpd_code')); return c && Date.now() < c.expiresAt ? c : null; } catch (e) { return codeStore._m && Date.now() < codeStore._m.expiresAt ? codeStore._m : null; } },
  set(c) { codeStore._m = c; try { localStorage.setItem('cpd_code', JSON.stringify(c)); } catch (e) {} },
  clear() { codeStore._m = null; try { localStorage.removeItem('cpd_code'); } catch (e) {} }
};

/* ---------- 4. 작은 도우미들 ---------- */
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const sleep = ms => new Promise(r => setTimeout(r, ms));
const clamp255 = v => (v < 0 ? 0 : v > 255 ? 255 : v);
function mkCanvas(w, h) { const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(w)); c.height = Math.max(1, Math.round(h)); return c; }
function luminance(hex) {
  const n = parseInt(hex.slice(1), 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map(v => { v /= 255; return v <= .03928 ? v / 12.92 : Math.pow((v + .055) / 1.055, 2.4); });
  return .2126 * r + .7152 * g + .0722 * b;
}
function shade(hex, amt) { // amt: -1(어둡게) ~ 1(밝게)
  const n = parseInt(hex.slice(1), 16);
  let r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
  const t = amt < 0 ? 0 : 255, p = Math.abs(amt);
  r = Math.round((t - r) * p + r); g = Math.round((t - g) * p + g); b = Math.round((t - b) * p + b);
  return '#' + ((1 << 24) + (r << 16) + (g << 8) + b).toString(16).slice(1);
}
function mulberry32(a) { return function () { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
function todayStr() { const d = new Date(); return `${d.getFullYear()}.${String(d.getMonth() + 1).padStart(2, '0')}.${String(d.getDate()).padStart(2, '0')}`; }
let toastTimer;
function toast(msg) {
  const t = $('#toast'); t.textContent = msg; t.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), 2200);
}

/* 폰트 로딩 (한글 웹폰트는 글자 단위로 나뉘어 있어 '쓸 글자'까지 함께 요청) */
async function ensureFont(family, weight = 400, text = '') {
  try { await document.fonts.load(`${weight} 40px "${family}"`, text || 'Aa가나✦'); } catch (e) { /* 무시 */ }
}
const BASE_FONTS_READY = Promise.all([
  ensureFont('Unbounded', 700, 'PHOTOBOOTH'), ensureFont('Space Mono', 400, '0123456789.✦ABCDEFGHIJKLMNOPQRSTUVWXYZ'),
  ensureFont('Space Mono', 700, '0123456789'), ensureFont('Press Start 2P', 400, 'PHOTOBOOTH♥'),
  ensureFont('Nanum Myeongjo', 700, 'PHOTOBOOTHAlwayslikethefirsttime')
]);

/* ---------- 5. 사운드 (파일 없이 WebAudio로 생성) ---------- */
let audioCtx = null;
function initAudio() {
  try { audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)(); audioCtx.resume(); } catch (e) { audioCtx = null; }
}
function beep(freq = 880, dur = 0.08, vol = 0.15) {
  if (!audioCtx) return;
  const o = audioCtx.createOscillator(), g = audioCtx.createGain();
  o.type = 'sine'; o.frequency.value = freq;
  g.gain.setValueAtTime(vol, audioCtx.currentTime);
  g.gain.exponentialRampToValueAtTime(0.0001, audioCtx.currentTime + dur);
  o.connect(g).connect(audioCtx.destination); o.start(); o.stop(audioCtx.currentTime + dur + .02);
}
function shutterSound() {
  if (!audioCtx) return;
  const make = (delay, len, vol) => {
    const buf = audioCtx.createBuffer(1, Math.floor(audioCtx.sampleRate * len), audioCtx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / d.length, 3);
    const src = audioCtx.createBufferSource(); src.buffer = buf;
    const hp = audioCtx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 1200;
    const g = audioCtx.createGain(); g.gain.value = vol;
    src.connect(hp).connect(g).connect(audioCtx.destination);
    src.start(audioCtx.currentTime + delay);
  };
  make(0, 0.05, 0.9); make(0.07, 0.09, 0.6); // "찰-칵"
}

/* ---------- 6. 샘플 사진 (카메라가 없을 때 체험용 & 썸네일용) ---------- */
const SAMPLE_TONES = [['#F9D5E3', '#F4A9C8'], ['#D7ECFA', '#A9D9F5'], ['#FBF1CF', '#F5D98B'], ['#E3DAF5', '#C3B3EA'],
  ['#D5F0E3', '#9ED9BD'], ['#F7F7F7', '#D6D7DD'], ['#FCE1D4', '#F5B79A'], ['#DDE3F7', '#A9B6EA']];
function makeSample(i, w = 960, h = 720, label = '') {
  const c = mkCanvas(w, h), x = c.getContext('2d');
  const [a, b] = SAMPLE_TONES[i % SAMPLE_TONES.length];
  const g = x.createLinearGradient(0, 0, w, h); g.addColorStop(0, a); g.addColorStop(1, b);
  x.fillStyle = g; x.fillRect(0, 0, w, h);
  const cx = w * (0.5 + ((i % 3) - 1) * 0.08), u = Math.min(w, h);
  x.fillStyle = 'rgba(255,255,255,.88)';
  x.beginPath(); x.ellipse(cx, h * 1.02, u * .36, u * .34, 0, 0, Math.PI * 2); x.fill();
  x.beginPath(); x.arc(cx, h * .46, u * .17, 0, Math.PI * 2); x.fill();
  x.fillStyle = 'rgba(39,39,45,.55)';
  x.beginPath(); x.arc(cx - u * .055, h * .45, u * .014, 0, Math.PI * 2); x.arc(cx + u * .055, h * .45, u * .014, 0, Math.PI * 2); x.fill();
  x.strokeStyle = 'rgba(39,39,45,.5)'; x.lineWidth = u * .012; x.lineCap = 'round';
  x.beginPath(); x.arc(cx, h * .48, u * .045, .15 * Math.PI, .85 * Math.PI); x.stroke();
  drawSparkle(x, w * .82, h * .2, u * .07, 'rgba(255,255,255,.9)');
  drawSparkle(x, w * .16, h * .3, u * .04, 'rgba(255,255,255,.75)');
  if (label) { x.fillStyle = 'rgba(39,39,45,.55)'; x.font = `700 ${Math.round(u * .05)}px "Space Mono", monospace`; x.fillText(label, u * .05, h - u * .06); }
  return c;
}
let SAMPLES = null;
/* 기본 사진: 실제 사진 8장 (assets/sampleN.jpg). 로드 전에는 임시 그림을 씁니다. */
const SAMPLE_SRC = Array.from({ length: 8 }, (_, i) => `assets/sample${i + 1}.jpg`);
const SAMPLE_IMGS = [];
let SAMPLE_READY = false;
function loadSampleImages() {
  if (SAMPLE_READY) return Promise.resolve();
  return Promise.all(SAMPLE_SRC.map((src, i) => new Promise(res => {
    const im = new Image();
    im.onload = () => { SAMPLE_IMGS[i] = im; res(); };
    im.onerror = () => res();
    im.src = src;
  }))).then(() => { SAMPLE_READY = true; });
}
const samples = () => {
  if (!SAMPLE_READY) return SAMPLE_SRC.map((_, i) => makeSample(i, 640, 480));
  return (SAMPLES ||= SAMPLE_SRC.map((_, i) => {
    const im = SAMPLE_IMGS[i];
    if (!im) return makeSample(i, 640, 480);
    const c = mkCanvas(im.naturalWidth, im.naturalHeight); c.getContext('2d').drawImage(im, 0, 0); return c;
  }));
};

/* ---------- 7. 그래픽 요소 (하트, 별, 픽셀 하트, 구름) ---------- */
function drawHeart(x, cx, cy, s, color) {
  x.save(); x.translate(cx, cy); x.scale(s / 32, s / 32); x.fillStyle = color;
  x.beginPath(); x.moveTo(0, 10);
  x.bezierCurveTo(-2, 6, -16, 0, -16, -8); x.bezierCurveTo(-16, -15, -8, -18, 0, -10);
  x.bezierCurveTo(8, -18, 16, -15, 16, -8); x.bezierCurveTo(16, 0, 2, 6, 0, 10);
  x.closePath(); x.fill(); x.restore();
}
function drawSparkle(x, cx, cy, s, color) {
  const r = s / 2, k = r * 0.22;
  x.save(); x.fillStyle = color; x.beginPath();
  x.moveTo(cx, cy - r); x.quadraticCurveTo(cx + k, cy - k, cx + r, cy); x.quadraticCurveTo(cx + k, cy + k, cx, cy + r);
  x.quadraticCurveTo(cx - k, cy + k, cx - r, cy); x.quadraticCurveTo(cx - k, cy - k, cx, cy - r);
  x.closePath(); x.fill(); x.restore();
}
const PIXEL_HEART = ['.XX.XX.', 'XHXXXXX', 'XXXXXXX', '.XXXXX.', '..XXX..', '...X...'];
function drawPixelHeart(x, cx, cy, s, color, hi) {
  const cell = s / 7, ox = cx - s / 2, oy = cy - (cell * 6) / 2;
  PIXEL_HEART.forEach((row, r) => [...row].forEach((ch, c) => {
    if (ch === '.') return;
    x.fillStyle = ch === 'H' ? hi : color;
    x.fillRect(Math.floor(ox + c * cell), Math.floor(oy + r * cell), Math.ceil(cell), Math.ceil(cell));
  }));
}
function drawCloud(x, cx, cy, s, color) {
  x.save(); x.fillStyle = color; x.beginPath();
  x.arc(cx - s * .22, cy + s * .05, s * .2, 0, Math.PI * 2); x.arc(cx, cy - s * .06, s * .26, 0, Math.PI * 2);
  x.arc(cx + s * .24, cy + s * .06, s * .18, 0, Math.PI * 2); x.rect(cx - s * .22, cy + s * .02, s * .46, s * .2);
  x.fill(); x.restore();
}
function roundRectPath(x, rx, ry, w, h, r) {
  r = Math.min(r, w / 2, h / 2); x.beginPath();
  x.moveTo(rx + r, ry); x.arcTo(rx + w, ry, rx + w, ry + h, r); x.arcTo(rx + w, ry + h, rx, ry + h, r);
  x.arcTo(rx, ry + h, rx, ry, r); x.arcTo(rx, ry, rx + w, ry, r); x.closePath();
}
function spacedText(x, text, cx, y, spacing, align = 'center') {
  const chars = [...text]; const widths = chars.map(c => x.measureText(c).width);
  const total = widths.reduce((a, b) => a + b, 0) + spacing * (chars.length - 1);
  let px = align === 'center' ? cx - total / 2 : align === 'right' ? cx - total : cx;
  const prev = x.textAlign; x.textAlign = 'left';
  chars.forEach((c, i) => { x.fillText(c, px, y); px += widths[i] + spacing; });
  x.textAlign = prev; return total;
}

/* 장식이 들어갈 '여백 좌표' (사진 영역을 절대 침범하지 않도록 계산) */
function decorPoints(L) {
  const P = [];
  if (L.kind === 'strip') {
    const m = L.side / 2, s = 30;
    P.push({ x: L.w * .2, y: 30, s: 32 }, { x: L.w * .8, y: 30, s: 32 });
    L.slots.forEach((sl, i) => {
      P.push({ x: i % 2 ? L.w - m : m, y: sl.y + sl.h * .5, s });
      if (i < L.slots.length - 1) P.push({ x: i % 2 ? m : L.w - m, y: sl.y + sl.h + L.gap / 2, s });
    });
    const c = L.caption;
    P.push({ x: 64, y: c.y + 52, s: 40 }, { x: L.w - 64, y: c.y + c.h - 62, s: 40 });
  } else {
    const m = L.side / 2, s = 40, sl = L.slots;
    P.push({ x: 110, y: 96, s: 62 }, { x: L.w - 110, y: 96, s: 62 });
    P.push({ x: m, y: sl[0].y + sl[0].h * .3, s }, { x: L.w - m, y: sl[1].y + sl[1].h * .75, s });
    P.push({ x: m, y: sl[2].y + sl[2].h * .7, s }, { x: L.w - m, y: sl[3].y + sl[3].h * .25, s });
    P.push({ x: L.w / 2, y: sl[0].y + sl[0].h + L.gap / 2, s: 22 });
    const c = L.caption;
    P.push({ x: 110, y: c.y + c.h * .45, s: 56 }, { x: L.w - 110, y: c.y + c.h * .45, s: 56 });
  }
  return P;
}

/* ---------- 8. 프레임 스타일 6종 ----------
   under(): 사진 아래에 그리는 배경 / over(): 사진 위(여백)에 그리는 장식 */
const STYLES = {
  classic: {
    name: '클래식 화이트', color: '#FFFFFF', radius: 0,
    brand: 'PHOTO BOOTH', brandFont: 'Nanum Myeongjo', brandWeight: 700, tagline: 'ALWAYS LIKE THE FIRST TIME',
    under(x, L, C) { x.fillStyle = C.bg; x.fillRect(0, 0, L.w, L.h); },
    over(x, L, C) {
      const c = L.caption; x.strokeStyle = C.line; x.lineWidth = 2;
      const y = c.y + c.h * .78;
      x.beginPath(); x.moveTo(L.w * .08, y - 6); x.lineTo(L.w * .2, y - 6); x.moveTo(L.w * .8, y - 6); x.lineTo(L.w * .92, y - 6); x.stroke();
      drawHeart(x, L.w * .07, y - 6, 14, C.accent); drawHeart(x, L.w * .93, y - 6, 14, C.accent);
    },
    accent: '#E7A3BC'
  },
  pink: {
    name: '러블리 핑크', color: '#F8D3E0', radius: 22,
    brand: 'LOVELY DAY', brandFont: 'Unbounded', brandWeight: 700, tagline: 'PHOTO BOOTH ♥ SCHOOL DAY',
    under(x, L, C) { x.fillStyle = C.bg; x.fillRect(0, 0, L.w, L.h); },
    over(x, L, C) {
      decorPoints(L).forEach((p, i) => drawHeart(x, p.x, p.y, p.s * (i % 3 === 0 ? 1 : .8), i % 2 ? '#FFFFFF' : C.accent));
    },
    accent: '#EE7FA8'
  },
  sky: {
    name: '스카이블루', color: '#CFE8F8', radius: 22,
    brand: 'BLUE MOMENT', brandFont: 'Unbounded', brandWeight: 700, tagline: 'PHOTO BOOTH ✦ CLEAR SKY',
    under(x, L, C) { x.fillStyle = C.bg; x.fillRect(0, 0, L.w, L.h); },
    over(x, L, C) {
      decorPoints(L).forEach((p, i) => (i % 3 === 1 ? drawCloud(x, p.x, p.y, p.s * .95, '#FFFFFF') : drawSparkle(x, p.x, p.y, p.s, i % 2 ? '#FFFFFF' : C.accent)));
    },
    accent: '#5DB5EA'
  },
  vintage: {
    name: '빈티지 필름', color: '#E9DCC0', radius: 0,
    brand: 'PHOTO BOOTH FILM', brandFont: 'Space Mono', brandWeight: 700, tagline: 'SAFETY FILM 5063',
    under(x, L, C) {
      x.fillStyle = C.bg; x.fillRect(0, 0, L.w, L.h);
      const rnd = mulberry32(5063), n = Math.round(L.w * L.h / 2600);
      for (let i = 0; i < n; i++) { x.fillStyle = `rgba(110,80,40,${.05 + rnd() * .16})`; const r = .6 + rnd() * 1.8; x.beginPath(); x.arc(rnd() * L.w, rnd() * L.h, r, 0, Math.PI * 2); x.fill(); }
      for (let i = 0; i < 6; i++) { const g = x.createRadialGradient(0, 0, 0, 0, 0, 1); x.save(); x.translate(rnd() * L.w, rnd() * L.h); x.scale(60 + rnd() * 120, 60 + rnd() * 120); g.addColorStop(0, 'rgba(160,120,60,.10)'); g.addColorStop(1, 'rgba(160,120,60,0)'); x.fillStyle = g; x.beginPath(); x.arc(0, 0, 1, 0, Math.PI * 2); x.fill(); x.restore(); }
      const v = x.createRadialGradient(L.w / 2, L.h / 2, Math.min(L.w, L.h) * .35, L.w / 2, L.h / 2, Math.max(L.w, L.h) * .75);
      v.addColorStop(0, 'rgba(90,60,20,0)'); v.addColorStop(1, 'rgba(90,60,20,.22)'); x.fillStyle = v; x.fillRect(0, 0, L.w, L.h);
      // 사진 뒤 검은 필름 띠
      const s = L.slots, pad = L.side - 16;
      const x0 = Math.min(...s.map(a => a.x)) - pad, x1 = Math.max(...s.map(a => a.x + a.w)) + (L.kind === 'grid' ? pad : 12);
      const y0 = s[0].y - 14, y1 = Math.max(...s.map(a => a.y + a.h)) + 14;
      x.fillStyle = '#17130F'; x.fillRect(x0, y0, x1 - x0, y1 - y0);
    },
    over(x, L, C) {
      const s = L.slots, pad = L.side - 16, bandX = Math.min(...s.map(a => a.x)) - pad;
      x.save(); x.fillStyle = '#E8D7B0'; x.font = `700 15px "Space Mono", monospace`;
      s.forEach((sl, i) => {
        if (L.kind === 'grid' && i % 2 === 1) return;
        x.save(); x.translate(bandX + pad / 2 + 5, sl.y + sl.h / 2); x.rotate(-Math.PI / 2);
        x.textAlign = 'center'; x.fillText(i % 2 === 0 ? 'PHOTO BOOTH SAFETY FILM 5063' : String(i + 1), 0, 0); x.restore();
      });
      x.restore();
      x.save(); x.fillStyle = C.soft; x.font = `700 24px "Space Mono", monospace`;
      const c = L.caption; x.translate(L.w - 30, c.y + c.h * .5); x.rotate(-Math.PI / 2); x.textAlign = 'center';
      const d = new Date(); x.fillText(`${['JAN','FEB','MAR','APR','MAY','JUN','JUL','AUG','SEP','OCT','NOV','DEC'][d.getMonth()]} ${d.getFullYear()}`, 0, 0); x.restore();
    },
    accent: '#8A5A2B'
  },
  y2k: {
    name: 'Y2K 실버', color: '#E4E5EA', radius: 30,
    brand: 'PHOTO✦BOOTH', brandFont: 'Unbounded', brandWeight: 700, tagline: 'KEEP SMILING ✦ Y2K EDITION',
    under(x, L, C) {
      const g = x.createLinearGradient(0, 0, L.w, L.h);
      g.addColorStop(0, shade(C.bg, .45)); g.addColorStop(.5, C.bg); g.addColorStop(1, shade(C.bg, -.08));
      x.fillStyle = g; x.fillRect(0, 0, L.w, L.h);
      L.slots.forEach(s => { x.strokeStyle = 'rgba(255,255,255,.9)'; x.lineWidth = 4; roundRectPath(x, s.x - 5, s.y - 5, s.w + 10, s.h + 10, 34); x.stroke(); });
    },
    over(x, L, C) {
      decorPoints(L).filter(p => !(p.x > L.w - L.side && p.y > L.slots[0].y && p.y < L.caption.y)) // 오른쪽 세로 문구 자리는 비움
        .forEach((p, i) => drawSparkle(x, p.x, p.y, p.s * (i % 2 ? .75 : 1.05), i % 2 ? '#FFFFFF' : C.ink));
      x.save(); x.fillStyle = C.soft; x.font = `700 13px "Space Mono", monospace`;
      const sl = L.slots; x.translate(L.w - L.side / 2 + 5, sl[0].y + (sl[sl.length - 1].y + sl[sl.length - 1].h - sl[0].y) / 2);
      x.rotate(Math.PI / 2); spacedText(x, 'KEEP YOURSELF SMILING  ✦  PHOTO BOOTH', 0, 0, 3); x.restore();
    },
    accent: '#9AA0AE'
  },
  pixel: {
    name: '레트로 픽셀', color: '#F7C9D6', radius: 0,
    brand: 'PHOTO BOOTH', brandFont: 'Press Start 2P', brandWeight: 400, tagline: 'PRESS ♥ TO SMILE',
    under(x, L, C) {
      x.fillStyle = C.bg; x.fillRect(0, 0, L.w, L.h);
      x.fillStyle = 'rgba(255,255,255,.95)';
      L.slots.forEach(s => x.fillRect(s.x - 8, s.y - 8, s.w + 16, s.h + 16)); // 도트 감성 흰 테두리
    },
    over(x, L, C) {
      decorPoints(L).forEach((p, i) => drawPixelHeart(x, p.x, p.y, Math.min(p.s, 36) * (i % 3 === 0 ? 1.15 : .9), '#E8574F', '#FFB3AE'));
    },
    accent: '#E8574F'
  }
};

/* ---------- 9. 사진 보정 처리 (모든 브라우저에서 동일하게 작동하는 픽셀 연산) ---------- */
function drawCover(x, img, w, h) {
  const iw = img.width, ih = img.height, r = Math.max(w / iw, h / ih), sw = w / r, sh = h / r;
  x.imageSmoothingEnabled = true; x.imageSmoothingQuality = 'high';
  x.drawImage(img, (iw - sw) / 2, (ih - sh) / 2, sw, sh, 0, 0, w, h);
}
function processPhoto(src, w, h, a) {
  const c = mkCanvas(w, h), x = c.getContext('2d', { willReadFrequently: true });
  w = c.width; h = c.height;
  drawCover(x, src, w, h);
  if (a.soft) { // 뽀샤시: 흐린 사본을 'screen'으로 얹어 빛 번짐(소프트 포커스) 효과
    const s1 = mkCanvas(w / 6, h / 6), s2 = mkCanvas(w / 18, h / 18), up = mkCanvas(w / 6, h / 6);
    s1.getContext('2d').drawImage(c, 0, 0, s1.width, s1.height);
    s2.getContext('2d').drawImage(s1, 0, 0, s2.width, s2.height);
    const ux = up.getContext('2d'); ux.imageSmoothingQuality = 'high'; ux.drawImage(s2, 0, 0, up.width, up.height);
    x.save(); x.globalCompositeOperation = 'screen'; x.globalAlpha = .45; x.drawImage(up, 0, 0, w, h); x.restore();
  }
  const neutral = !a.soft && !a.mono && !a.brightness && !a.saturation && !a.contrast;
  if (neutral) return c;
  const bri = 1 + a.brightness / 100 + (a.soft ? .05 : 0);
  const con = 1 + a.contrast / 100 - (a.soft ? .08 : 0);
  const sat = a.mono ? 0 : 1 + a.saturation / 100 + (a.soft ? -.04 : 0);
  const warm = a.soft && !a.mono ? [9, 3, 7] : [0, 0, 0];  // 화사한 핑크빛 피부톤
  const lut = [new Uint8ClampedArray(256), new Uint8ClampedArray(256), new Uint8ClampedArray(256)];
  for (let v = 0; v < 256; v++) { const base = (v * bri - 128) * con + 128; for (let k = 0; k < 3; k++) lut[k][v] = clamp255(base + warm[k]); }
  const img = x.getImageData(0, 0, w, h), d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    let r = lut[0][d[i]], g = lut[1][d[i + 1]], b = lut[2][d[i + 2]];
    if (sat !== 1) { const l = .299 * r + .587 * g + .114 * b; r = l + (r - l) * sat; g = l + (g - l) * sat; b = l + (b - l) * sat; }
    d[i] = r; d[i + 1] = g; d[i + 2] = b;
  }
  x.putImageData(img, 0, 0);
  return c;
}

/* ---------- 9-B. 스티커 라이브러리 (직접 그린 벡터 → 인쇄해도 선명) ----------
   모든 스티커는 (0,0)을 중심으로 한 변 s인 정사각형 안에 그립니다. */
function strokeFill(x, fill, stroke, lw) { x.fillStyle = fill; x.fill(); if (stroke) { x.lineWidth = lw; x.strokeStyle = stroke; x.lineJoin = 'round'; x.stroke(); } }
function faceBase(x, s) {
  x.beginPath(); x.arc(0, 0, s * .44, 0, Math.PI * 2); strokeFill(x, '#FFD84A', '#2A2A30', s * .04);
  x.fillStyle = 'rgba(244,120,150,.55)';
  x.beginPath(); x.ellipse(-s * .25, s * .1, s * .07, s * .045, 0, 0, Math.PI * 2); x.ellipse(s * .25, s * .1, s * .07, s * .045, 0, 0, Math.PI * 2); x.fill();
}
function smileMouth(x, s) { x.beginPath(); x.lineWidth = s * .04; x.lineCap = 'round'; x.strokeStyle = '#2A2A30'; x.arc(0, s * .08, s * .16, .15 * Math.PI, .85 * Math.PI); x.stroke(); }
function star5(x, r1, r2) { x.beginPath(); for (let i = 0; i < 10; i++) { const r = i % 2 ? r2 : r1, a = -Math.PI / 2 + i * Math.PI / 5; x.lineTo(Math.cos(a) * r, Math.sin(a) * r); } x.closePath(); }
function heartPath(x, s) { // 중심 기준, 폭 s
  const k = s / 32; x.beginPath(); x.moveTo(0, 10 * k);
  x.bezierCurveTo(-2 * k, 6 * k, -16 * k, 0, -16 * k, -8 * k); x.bezierCurveTo(-16 * k, -15 * k, -8 * k, -18 * k, 0, -10 * k);
  x.bezierCurveTo(8 * k, -18 * k, 16 * k, -15 * k, 16 * k, -8 * k); x.bezierCurveTo(16 * k, 0, 2 * k, 6 * k, 0, 10 * k); x.closePath();
}
const STICKERS = [
  { id: 'pxheart', name: '레트로 하트', draw(x, s) { drawPixelHeart(x, 0, 0, s * .86, '#E8574F', '#FFB3AE'); } },
  { id: 'pxheart2', name: '핑크 픽셀', draw(x, s) { drawPixelHeart(x, 0, 0, s * .86, '#F27EAD', '#FFE3EE'); } },
  { id: 'shades', name: '선글라스', draw(x, s) {
    const w = s * .96;
    x.fillStyle = '#1B1B20'; x.fillRect(-w / 2, -s * .14, w, s * .07);
    [-1, 1].forEach(d => { x.beginPath(); roundRectPath(x, d < 0 ? -w / 2 + s * .02 : s * .05, -s * .12, w / 2 - s * .07, s * .27, s * .1); x.fillStyle = '#1B1B20'; x.fill();
      x.fillStyle = 'rgba(255,255,255,.55)'; x.beginPath(); x.ellipse(d < 0 ? -w * .32 : w * .18, -s * .04, s * .06, s * .025, -.5, 0, Math.PI * 2); x.fill(); });
  } },
  { id: 'heartshades', name: '하트 안경', draw(x, s) {
    x.strokeStyle = '#2A2A30'; x.lineWidth = s * .035; x.beginPath(); x.moveTo(-s * .08, -s * .06); x.quadraticCurveTo(0, -s * .12, s * .08, -s * .06); x.stroke();
    [-1, 1].forEach(d => { x.save(); x.translate(d * s * .25, 0); heartPath(x, s * .46); strokeFill(x, '#FF6FA5', '#2A2A30', s * .035);
      x.fillStyle = 'rgba(255,255,255,.6)'; x.beginPath(); x.ellipse(-s * .07, -s * .07, s * .04, s * .02, -.6, 0, Math.PI * 2); x.fill(); x.restore(); });
  } },
  { id: 'smile', name: '스마일', draw(x, s) {
    faceBase(x, s); x.fillStyle = '#2A2A30';
    x.beginPath(); x.ellipse(-s * .14, -s * .08, s * .035, s * .06, 0, 0, Math.PI * 2); x.ellipse(s * .14, -s * .08, s * .035, s * .06, 0, 0, Math.PI * 2); x.fill(); smileMouth(x, s);
  } },
  { id: 'wink', name: '윙크', draw(x, s) {
    faceBase(x, s); x.fillStyle = '#2A2A30';
    x.beginPath(); x.ellipse(-s * .14, -s * .08, s * .035, s * .06, 0, 0, Math.PI * 2); x.fill();
    x.lineWidth = s * .04; x.lineCap = 'round'; x.strokeStyle = '#2A2A30'; x.beginPath(); x.moveTo(s * .08, -s * .1); x.lineTo(s * .2, -s * .06); x.lineTo(s * .08, -s * .02); x.stroke();
    smileMouth(x, s); x.beginPath(); x.arc(s * .04, s * .2, s * .06, 0, Math.PI); x.fillStyle = '#F47896'; x.fill();
  } },
  { id: 'loveeyes', name: '하트 눈', draw(x, s) {
    faceBase(x, s);
    [-1, 1].forEach(d => { x.save(); x.translate(d * s * .15, -s * .07); heartPath(x, s * .2); x.fillStyle = '#E8384F'; x.fill(); x.restore(); });
    x.beginPath(); x.arc(0, s * .1, s * .15, 0, Math.PI); x.closePath(); strokeFill(x, '#7A2A36', '#2A2A30', s * .03);
  } },
  { id: 'rainbow', name: '무지개', draw(x, s) {
    const cols = ['#FF6B6B', '#FFA94D', '#FFD84A', '#69DB7C', '#74C0FC', '#B197FC'], bw = s * .055;
    cols.forEach((c, i) => { x.beginPath(); x.lineWidth = bw; x.strokeStyle = c; x.arc(0, s * .18, s * .42 - i * bw, Math.PI, 0); x.stroke(); });
    [-1, 1].forEach(d => drawCloud(x, d * s * .3, s * .2, s * .34, '#FFFFFF'));
    [-1, 1].forEach(d => { x.save(); x.globalCompositeOperation = 'destination-over'; drawCloud(x, d * s * .3, s * .21, s * .38, '#CFE8F8'); x.restore(); });
  } },
  { id: 'cloud', name: '구름', draw(x, s) {
    drawCloud(x, 0, s * .02, s * .98, '#B9DDF5'); drawCloud(x, 0, 0, s * .9, '#FFFFFF');
    x.fillStyle = '#2A2A30'; x.beginPath(); x.arc(-s * .1, s * .02, s * .025, 0, Math.PI * 2); x.arc(s * .1, s * .02, s * .025, 0, Math.PI * 2); x.fill();
    x.fillStyle = 'rgba(244,120,150,.6)'; x.beginPath(); x.ellipse(-s * .18, s * .07, s * .04, s * .025, 0, 0, Math.PI * 2); x.ellipse(s * .18, s * .07, s * .04, s * .025, 0, 0, Math.PI * 2); x.fill();
  } },
  { id: 'sparkle', name: '반짝', draw(x, s) {
    drawSparkle(x, -s * .08, s * .02, s * .74, '#FFD84A'); drawSparkle(x, -s * .08, s * .02, s * .34, '#FFF6C9');
    drawSparkle(x, s * .3, -s * .28, s * .26, '#F4A9C8'); drawSparkle(x, s * .3, s * .3, s * .18, '#A9D9F5');
  } },
  { id: 'star', name: '스타', draw(x, s) {
    star5(x, s * .46, s * .22); strokeFill(x, '#FFD84A', '#2A2A30', s * .035);
    x.fillStyle = '#2A2A30'; x.beginPath(); x.arc(-s * .07, -s * .01, s * .025, 0, Math.PI * 2); x.arc(s * .07, -s * .01, s * .025, 0, Math.PI * 2); x.fill();
    x.lineWidth = s * .025; x.strokeStyle = '#2A2A30'; x.beginPath(); x.arc(0, s * .04, s * .05, .1 * Math.PI, .9 * Math.PI); x.stroke();
  } },
  { id: 'crown', name: '왕관', draw(x, s) {
    x.beginPath(); x.moveTo(-s * .42, s * .25); x.lineTo(-s * .42, -s * .15); x.lineTo(-s * .2, s * .03); x.lineTo(0, -s * .3); x.lineTo(s * .2, s * .03); x.lineTo(s * .42, -s * .15); x.lineTo(s * .42, s * .25); x.closePath();
    strokeFill(x, '#FFCE3A', '#2A2A30', s * .035);
    [['#FF6FA5', -s * .22], ['#74C0FC', 0], ['#69DB7C', s * .22]].forEach(([c, px]) => { x.beginPath(); x.arc(px, s * .14, s * .055, 0, Math.PI * 2); strokeFill(x, c, '#2A2A30', s * .02); });
    [-s * .42, 0, s * .42].forEach((px, i) => { x.beginPath(); x.arc(px, i === 1 ? -s * .33 : -s * .18, s * .04, 0, Math.PI * 2); strokeFill(x, '#FFFFFF', '#2A2A30', s * .02); });
  } },
  { id: 'ribbon', name: '리본', draw(x, s) {
    [-1, 1].forEach(d => { x.beginPath(); x.moveTo(0, 0); x.bezierCurveTo(d * s * .2, -s * .32, d * s * .5, -s * .2, d * s * .44, 0); x.bezierCurveTo(d * s * .5, s * .2, d * s * .2, s * .3, 0, 0); strokeFill(x, '#F784B2', '#2A2A30', s * .035);
      x.beginPath(); x.moveTo(d * s * .04, s * .04); x.lineTo(d * s * .22, s * .42); x.lineTo(d * s * .1, s * .36); x.lineTo(d * s * .02, s * .44); x.closePath(); strokeFill(x, '#F06AA0', '#2A2A30', s * .03); });
    x.beginPath(); roundRectPath(x, -s * .08, -s * .1, s * .16, s * .2, s * .05); strokeFill(x, '#FFB3CF', '#2A2A30', s * .035);
  } },
  { id: 'catears', name: '고양이 귀', draw(x, s) {
    [-1, 1].forEach(d => { x.beginPath(); x.moveTo(d * s * .46, s * .2); x.lineTo(d * s * .36, -s * .32); x.lineTo(d * s * .1, s * .08); x.closePath(); strokeFill(x, '#2A2A30', '#2A2A30', s * .03);
      x.beginPath(); x.moveTo(d * s * .38, s * .12); x.lineTo(d * s * .34, -s * .16); x.lineTo(d * s * .2, s * .05); x.closePath(); x.fillStyle = '#F7A8C6'; x.fill(); });
  } },
  { id: 'blush', name: '볼터치', draw(x, s) {
    [-1, 1].forEach(d => { x.fillStyle = 'rgba(247,120,160,.75)'; x.beginPath(); x.ellipse(d * s * .27, 0, s * .17, s * .1, 0, 0, Math.PI * 2); x.fill();
      x.strokeStyle = 'rgba(214,70,120,.9)'; x.lineWidth = s * .025; x.lineCap = 'round';
      for (let k = -1; k <= 1; k++) { x.beginPath(); x.moveTo(d * s * .27 + k * s * .07 - s * .02, s * .04); x.lineTo(d * s * .27 + k * s * .07 + s * .02, -s * .04); x.stroke(); } });
  } },
  { id: 'flower', name: '꽃', draw(x, s) {
    for (let i = 0; i < 5; i++) { x.save(); x.rotate(i * Math.PI * 2 / 5); x.beginPath(); x.ellipse(0, -s * .22, s * .14, s * .2, 0, 0, Math.PI * 2); strokeFill(x, '#FFB3CF', '#2A2A30', s * .03); x.restore(); }
    x.beginPath(); x.arc(0, 0, s * .12, 0, Math.PI * 2); strokeFill(x, '#FFD84A', '#2A2A30', s * .03);
  } },
  { id: 'hi', name: '말풍선', draw(x, s) {
    x.beginPath(); roundRectPath(x, -s * .44, -s * .3, s * .88, s * .46, s * .18);
    x.moveTo(-s * .2, s * .14); x.lineTo(-s * .3, s * .38); x.lineTo(-s * .02, s * .16);
    strokeFill(x, '#FFFFFF', '#2A2A30', s * .035);
    x.fillStyle = '#2A2A30'; x.font = `700 ${Math.round(s * .24)}px "Unbounded", sans-serif`; x.textAlign = 'center'; x.textBaseline = 'middle'; x.fillText('HI!', 0, -s * .07);
  } },
  { id: 'love', name: 'LOVE', draw(x, s) {
    x.font = `400 ${Math.round(s * .2)}px "Press Start 2P", monospace`; x.textAlign = 'center'; x.textBaseline = 'middle';
    x.lineWidth = s * .06; x.strokeStyle = '#FFFFFF'; x.lineJoin = 'round'; x.strokeText('LOVE', 0, s * .02);
    x.fillStyle = '#E8574F'; x.fillText('LOVE', 0, s * .02);
    drawPixelHeart(x, s * .36, -s * .24, s * .2, '#E8574F', '#FFB3AE');
  } }
];
const stickerById = id => STICKERS.find(t => t.id === id) || STICKERS[0];
function drawSticker(x, st) {
  x.save(); x.translate(st.x, st.y); x.rotate(st.rot || 0);
  x.textAlign = 'center'; x.textBaseline = 'middle'; x.setLineDash([]);
  stickerById(st.type).draw(x, st.size);
  x.restore();
}
function stickerCanvas(type, px) {
  const c = mkCanvas(px, px), x = c.getContext('2d');
  drawSticker(x, { type, x: px / 2, y: px / 2, size: px * .94, rot: 0 }); return c;
}

/* ---------- 10. ★ 프레임 렌더러 (미리보기 = 최종 PNG) ---------- */
function frameColors(styleId, bg) {
  const st = STYLES[styleId], light = luminance(bg) > 0.45;
  return { bg, light, ink: light ? '#27272D' : '#F5F5F7', soft: light ? 'rgba(39,39,45,.5)' : 'rgba(255,255,255,.6)',
    line: light ? 'rgba(39,39,45,.28)' : 'rgba(255,255,255,.35)', accent: st.accent };
}
function renderFrame(canvas, { L, scale, photos, adjust, deco, stickers = [], preview = false }) {
  canvas.width = Math.round(L.w * scale); canvas.height = Math.round(L.h * scale);
  if (L.image) return renderImageFrame(canvas, { L, scale, photos, adjust, stickers, preview, fields: deco === state.deco ? state.fields : null });
  const x = canvas.getContext('2d'); const st = STYLES[deco.style] || STYLES.classic;
  const C = frameColors(deco.style, deco.color);
  x.save(); x.scale(scale, scale);
  st.under(x, L, C);
  // 사진 배치
  L.slots.forEach((s, i) => {
    const src = photos[i];
    x.save(); roundRectPath(x, s.x, s.y, s.w, s.h, st.radius); x.clip();
    if (src) {
      const p = processPhoto(src, s.w * scale, s.h * scale, adjust);
      x.drawImage(p, s.x, s.y, s.w, s.h);
    } else if (preview) {
      x.fillStyle = C.light ? 'rgba(39,39,45,.07)' : 'rgba(255,255,255,.12)'; x.fillRect(s.x, s.y, s.w, s.h);
      x.strokeStyle = C.light ? 'rgba(39,39,45,.25)' : 'rgba(255,255,255,.4)'; x.setLineDash([14, 10]); x.lineWidth = 3;
      roundRectPath(x, s.x + 6, s.y + 6, s.w - 12, s.h - 12, Math.max(0, st.radius - 6)); x.stroke(); x.setLineDash([]);
      x.fillStyle = C.light ? 'rgba(39,39,45,.35)' : 'rgba(255,255,255,.55)';
      x.font = `700 ${Math.round(Math.min(s.w, s.h) * .28)}px "Unbounded", sans-serif`; x.textAlign = 'center'; x.textBaseline = 'middle';
      x.fillText(String(i + 1), s.x + s.w / 2, s.y + s.h / 2);
    }
    x.restore();
  });
  st.over(x, L, C);
  x.textAlign = 'center'; x.textBaseline = 'middle';
  // 상단 타이틀 (엽서형)
  if (L.header) {
    const h = L.header; x.fillStyle = deco.style === 'classic' ? (C.light ? '#D58BA5' : '#F4A9C8') : C.ink;
    const fs = st.brandFont === 'Press Start 2P' ? 40 : st.brandFont === 'Space Mono' ? 48 : 60;
    x.font = `${st.brandWeight} ${fs}px "${st.brandFont}", sans-serif`;
    spacedText(x, st.brand, L.w / 2, h.h * .44, st.brandFont === 'Unbounded' ? 4 : 8);
    x.font = `400 18px "Space Mono", monospace`; x.fillStyle = C.soft;
    const tw = spacedText(x, st.tagline, L.w / 2, h.h * .78, 3);
    x.strokeStyle = C.line; x.lineWidth = 2; x.beginPath();
    x.moveTo(L.w / 2 - tw / 2 - 150, h.h * .78); x.lineTo(L.w / 2 - tw / 2 - 24, h.h * .78);
    x.moveTo(L.w / 2 + tw / 2 + 24, h.h * .78); x.lineTo(L.w / 2 + tw / 2 + 150, h.h * .78); x.stroke();
  }
  // 하단 문구 + 날짜
  const c = L.caption, f = fontById(deco.font), text = (deco.text || '').trim();
  const maxW = L.w - (L.kind === 'grid' ? 320 : 120);
  if (text) {
    let size = Math.min(c.h * .34, L.kind === 'grid' ? 74 : 58) * f.scale;
    x.font = `${f.weight} ${size}px "${f.id}", sans-serif`;
    while (x.measureText(text).width > maxW && size > 14) { size -= 2; x.font = `${f.weight} ${size}px "${f.id}", sans-serif`; }
    x.fillStyle = C.ink; x.fillText(text, L.w / 2, c.y + c.h * .44);
  } else {
    const fs = (st.brandFont === 'Press Start 2P' ? 22 : st.brandFont === 'Space Mono' ? 28 : 34) * (L.kind === 'grid' ? 1.3 : 1);
    x.font = `${st.brandWeight} ${fs}px "${st.brandFont}", sans-serif`; x.fillStyle = C.ink;
    spacedText(x, st.brand, L.w / 2, c.y + c.h * .44, 4);
  }
  x.font = st.brandFont === 'Press Start 2P' ? `400 12px "Press Start 2P", monospace` : `400 17px "Space Mono", monospace`;
  x.fillStyle = C.soft;
  spacedText(x, `${todayStr()}  ${L.kind === 'grid' ? '✦ ' + st.tagline : '✦ PHOTO BOOTH'}`, L.w / 2, c.y + c.h * .8, 2);
  // 스티커 (맨 위에 — 사진 위에도 붙일 수 있음)
  stickers.forEach(stk => drawSticker(x, stk));
  x.restore();
  return canvas;
}

/* ---------- 그림 프레임 렌더러 & 컷별 조각 오버레이 ---------- */
const IMG_CACHE = {};
function loadFrameOnce(f) {
  return new Promise(res => {
    if (IMG_CACHE[f.file]) return res();
    const im = new Image();
    im.onload = () => { IMG_CACHE[f.file] = im; res(); };
    im.onerror = () => res();
    im.src = f.file + (f.ext || '_frame.png');
  });
}
/* kindId를 주면 그 모양의 그림 프레임만 기다리고, 나머지는 뒤에서 조용히 받음 (첫 화면 대기 최소화) */
async function loadImageAssets(kindId) {
  await loadSampleImages();
  const all = Object.values(IMG_FRAMES);
  if (!kindId) return Promise.all(all.map(loadFrameOnce));
  await Promise.all(all.filter(f => f.kind === kindId).map(loadFrameOnce));
  setTimeout(() => all.forEach(loadFrameOnce), 0);
}
/* 졸업 증서의 Name · Date · No. 줄 위에 입력한 글자를 씀 (길면 글자를 줄여서 줄 안에 맞춤) */
const FIELD_INFO = { name: { label: '이름 (Name)', type: 'text', max: 12, hint: '예) 김하늘' }, date: { label: '날짜 (Date)', type: 'date' }, no: { label: '번호 (No.)', type: 'text', max: 14, hint: '예) 제 6-3-12 호' } };
const FIELD_FONT = 'Nanum Pen Script';
const todayISO = () => { const d = new Date(); return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('-'); };
const DEFAULT_FIELDS = () => ({ name: '', date: todayISO(), no: '' });
const fieldText = (key, v) => (key === 'date' ? String(v || '').replace(/-/g, '. ') : String(v || '').trim());
function drawFields(x, L, values) {
  L.fields.forEach(f => {
    const t = fieldText(f.key, values[f.key]); if (!t) return;
    let size = 54; const set = () => { x.font = `400 ${size}px "${FIELD_FONT}", "Gaegu", sans-serif`; };
    x.save(); x.fillStyle = '#26262B'; x.textAlign = 'center'; x.textBaseline = 'alphabetic'; set();
    while (size > 20 && x.measureText(t).width > f.w - 8) { size -= 2; set(); }
    x.fillText(t, f.x + f.w / 2, f.y - 9); x.restore();
  });
}
function renderImageFrame(canvas, { L, scale, photos, adjust, stickers = [], preview = false, fields = null }) {
  const x = canvas.getContext('2d'); x.save(); x.scale(scale, scale);
  const frame = IMG_CACHE[L.image];
  const drawFrame = () => { if (frame) x.drawImage(frame, 0, 0, L.w, L.h); else { x.fillStyle = '#FFFFFF'; x.fillRect(0, 0, L.w, L.h); } };
  if (!L.transparent) drawFrame(); // 흰 칸 프레임: 프레임을 먼저
  L.slots.forEach((s, i) => {
    const src = photos[i];
    if (src) x.drawImage(processPhoto(src, s.w * scale, s.h * scale, adjust), s.x, s.y, s.w, s.h);
    else if (preview) { x.fillStyle = 'rgba(39,39,45,.12)'; x.fillRect(s.x, s.y, s.w, s.h); }
  });
  if (L.transparent) drawFrame(); // 투명 칸 프레임: 사진 위에 프레임 (칸을 침범한 부분이 사진 앞에 보임)
  if (fields && L.fields?.length) drawFields(x, L, fields);
  stickers.forEach(stk => drawSticker(x, stk));
  x.restore();
  return canvas;
}
/* 촬영 중 현재 컷에 해당하는 프레임 조각만 카메라 위에 겹침 (조각 = 칸 주변만, 칸 안은 투명) */
let cutIdx = 0;
function ensureCutOverlay() {
  let ov = $('#cutOverlay');
  if (!ov) {
    ov = document.createElement('img'); ov.id = 'cutOverlay'; ov.alt = ''; ov.hidden = true;
    ov.style.cssText = 'position:absolute;pointer-events:none;z-index:3;max-width:none';
    $('#cropGuide').appendChild(ov);   // 가이드 안에 붙여서 화면 회전·크기 변화에도 함께 움직이게
  }
  return ov;
}
function setCutOverlay(k) {
  const L = layout(), ov = ensureCutOverlay();
  if (!L.image) { ov.hidden = true; return; }
  const src = L.cutPieces ? cutPiece(L, k) : `${L.image}_piece${k + 1}.png`;
  if (!src) { ov.hidden = true; return; }
  cutIdx = k; ov.src = src; ov.hidden = false; placeCutOverlay();
}
/* 조각 그림이 없는 프레임: 큰 프레임에서 칸 주변만 잘라 만듦 (한 번 만든 것은 기억) */
const PIECE_CACHE = {};
function cutPiece(L, k) {
  const key = L.id + k, im = IMG_CACHE[L.image], pc = L.pieces[k];
  if (PIECE_CACHE[key]) return PIECE_CACHE[key];
  if (!im || !pc) return '';
  const [px, py, pw, ph] = pc.map(v => v / L.scale), c = document.createElement('canvas');
  c.width = Math.round(pw); c.height = Math.round(ph);
  c.getContext('2d').drawImage(im, px, py, pw, ph, 0, 0, c.width, c.height);
  return (PIECE_CACHE[key] = c.toDataURL('image/png'));
}
function placeCutOverlay() {
  const ov = $('#cutOverlay'); if (!ov || ov.hidden) return;
  const L = layout(), pc = L.pieces?.[cutIdx]; if (!pc) return;
  // 가이드(첫 칸 비율)의 % 로 배치 → 측정 타이밍과 무관하게 항상 가이드와 같이 움직임
  const slot0 = L.slots[0], slot = L.slots[cutIdx], [px, py, pw, ph] = pc;
  ov.style.left = ((px - slot.x) / slot0.w * 100) + '%';
  ov.style.top = ((py - slot.y) / slot0.h * 100) + '%';
  ov.style.width = (pw / slot0.w * 100) + '%';
  ov.style.height = (ph / slot0.h * 100) + '%';
}

/* 화면용 미리보기 (해상도를 화면에 맞춰 가볍게) */
function previewScale(L, targetH = 1100) { return Math.min(1, targetH / L.h); }
const slotPhotos = () => layout().slots.map((_, k) => (state.selection[k] != null && state.confirmed ? state.confirmed[state.selection[k]].canvas : null));
const rafJobs = new Map();
function scheduleRender(key, fn) {
  if (rafJobs.has(key)) return;
  rafJobs.set(key, requestAnimationFrame(() => { rafJobs.delete(key); fn(); }));
}

/* ---------- 11. 화면 전환 & 진행 단계 표시 ---------- */
const STEP_OF = { home: 0, phoneGuide: 0, code: 0, tlogin: 0, teacher: 0, kind: 1, layout: 1, shoot: 2, review: 3, compare: 3, pick: 4, adjust: 5, frame: 5, decorate: 6, sticker: 7, send: 8 };
const STEP_NAMES = ['', '프레임', '촬영', '확인', '고르기', '보정', '꾸미기', '스티커', '전송'];
/* ---------- 선생님 타이머 (프레임 고르기 · 꾸며기 단계만) ----------
   선생님이 타이머를 정하려면 주소에 ?timer=60 또는 ?timer=100 을 붙여 열어요. 기본은 끄기(0). */
const SELECT_TIMER_SEC = (() => { const t = Number(new URLSearchParams(location.search).get('timer')); return [60, 100].includes(t) ? t : 0; })();
let selTimer = null;
function stopSelectTimer() {
  clearTimeout(selTimer); selTimer = null;
  ['layoutTimer', 'decoTimer'].forEach(id => { const el = document.getElementById(id); if (el) el.hidden = true; });
}
function startSelectTimer() {
  stopSelectTimer();
  if (!SELECT_TIMER_SEC) return;
  const screen = state.screen, id = screen === 'decorate' ? 'decoTimer' : 'layoutTimer';
  let left = SELECT_TIMER_SEC;
  const tick = () => {
    if (state.screen !== screen) return;
    const el = document.getElementById(id);
    if (el) { el.hidden = false; el.textContent = `⏱ 남은 시간 ${left}초`; }
    if (left <= 0) { autoAdvance(screen); return; }
    left -= 1;
    selTimer = setTimeout(tick, 1000);
  };
  tick();
}
function autoAdvance(screen) {
  stopSelectTimer();
  if (screen === 'layout') {
    const K = kindById(state.kindId);
    const first = Object.values(LAYOUTS).find(L => L.kindId === K?.id);
    if (!state.layoutId && first) state.layoutId = first.id; // 안 고르면 첫 번째 프레임으로
    toast('시간이 끜나서 다음 단계로 넘어갈게요');
    if (!state.layoutId) { show('kind'); return; }
    state.shootingFor = 'A'; show('shoot');
  } else if (screen === 'decorate') {
    toast('시간이 끜나서 스티커 단계로 넘어갈게요');
    show('sticker');
  }
}
/* 진행 표시줄 또는 이미 갈 단계로 돌아가기 (촬영 이후 단계는 제외, 사진은 그대로 남음) */
const BACK_TO = { 4: 'pick', 5: 'adjust', 6: 'decorate', 7: 'sticker' };
function goBackStep(n) {
  const target = BACK_TO[n];
  if (!target || !state.confirmed || state.sending || state.sent) return;
  if (STEP_OF[state.screen] <= n) return;
  show(target);
}
/* 프레임 크게 보기 */
let zoomId = null;
function openZoom(id) {
  const L = LAYOUTS[id]; if (!L) return;
  zoomId = id;
  renderFrame($('#zoomCanvas'), { L, scale: Math.min(1, 560 / L.h), photos: samples().slice(0, L.cuts), adjust: DEFAULT_ADJUST(), deco: DEFAULT_DECO(), preview: true });
  $('#zoomName').textContent = `${L.name} · ${L.sub}`;
  $('#zoomModal').hidden = false;
}
function closeZoom() { $('#zoomModal').hidden = true; zoomId = null; }

/* 위쪽 진행 바 높이를 CSS 변수로 보관 (고정 사진 미리보기가 그 아래에 붙도록) */
function syncTopbarH() { const h = $('#topbar')?.offsetHeight || 64; document.documentElement.style.setProperty('--topbar-h', h + 'px'); }
function show(name) {
  stopSelectTimer();
  if (state.screen === 'shoot' && name !== 'shoot') stopCamera();
  if (state.screen === 'teacher' && name !== 'teacher') leaveTeacher();
  state.screen = name;
  $$('.screen').forEach(s => s.classList.toggle('active', s.dataset.screen === name));
  const step = STEP_OF[name];
  document.body.dataset.screen = name;
  document.body.classList.toggle('phone', phoneSession && name !== 'home' && name !== 'tlogin' && name !== 'teacher');
  document.body.classList.toggle('split', ['adjust', 'frame', 'decorate'].includes(name));
  $$('.phone-retake').forEach(b => { b.hidden = state.retakeUsed || !['decorate', 'sticker'].includes(name); }); // 휴대폰 '사진 찍기' 버튼: 꺼미기·스티커에서만, 다시 찍기 한 번으로 제한 // 보정·프레임·꾸미기: 사진 고정 + 아래 스크롤
  syncTopbarH();
  $('#stepper').hidden = step === 0;
  $$('#stepper .step').forEach((el, i) => { el.classList.toggle('done', i + 1 < step); el.classList.toggle('current', i + 1 === step); });
  $('#stepLabel').textContent = step ? `STEP ${String(step).padStart(2, '0')} / 08 · ${STEP_NAMES[step]}` : '';
  $('#stepBar').style.width = `${(step / 8) * 100}%`;
  window.scrollTo(0, 0);
  const enter = { home: syncHome, phoneGuide: enterPhoneGuide, code: enterCode, tlogin: enterTeacherLogin, teacher: enterTeacher, kind: enterKind, layout: enterLayoutPaged, shoot: enterShoot, review: enterReview, compare: enterCompare, pick: enterPick, adjust: enterAdjust, frame: enterFrameChoice, decorate: enterDecorate, sticker: enterSticker, send: enterSend }[name];
  if (enter) enter();
  if (name === 'layout' || name === 'decorate') startSelectTimer();
}

/* ---------- 휴대폰 안내 (세로 방향 고정 경고 → 이해했어요 → 다음) ---------- */
function enterPhoneGuide() { $('#phoneUnderstand').checked = false; $('#btnPhoneNext').disabled = true; }

/* ---------- HOME ---------- */
async function renderHome() {
  await BASE_FONTS_READY;
  await loadSampleImages();
  const s = samples();
  renderFrame($('#homeStripL'), { L: LAYOUTS.strip4, scale: .32, photos: [s[0], s[1], s[2], s[3]], adjust: DEFAULT_ADJUST(), deco: { ...DEFAULT_DECO(), style: 'pink', color: '#F8D3E0' } });
  renderFrame($('#homeStripR'), { L: LAYOUTS.strip4, scale: .32, photos: [s[4], s[5], s[6], s[7]], adjust: DEFAULT_ADJUST(), deco: { ...DEFAULT_DECO(), style: 'y2k', color: '#E4E5EA' } });
}

function syncHome() {
  const c = codeStore.get();
  $('#codeChip').hidden = !c;
  if (c) $('#codeChipVal').textContent = c.code;
  $('#homeTestBadge').hidden = MODE !== 'local';
  syncOutbox();
}

/* ---------- 선생님 QR코드로 들어왔을 때 (주소 끝의 ?c=코드&k=열쇠) ---------- */
async function enterByQr(code, key) {
  toast('입장 코드를 확인하고 있어요…');
  try {
    const j = await backend.checkCode(code, key);
    codeStore.set({ code: j.code || code, key: j.key, expiresAt: j.expiresAt });
    syncHome(); toast('입장 완료! 사용할 기기를 골라 시작하세요 ✦');
  } catch (err) { codeStore.clear(); syncHome(); toast(errorText(err)); }
}

/* ---------- 아직 못 보낸 사진 (보관함) ----------
   인터넷이 끊겨도 사진은 이 기기에 남아 있고, 연결되면 자동으로 다시 보냅니다. */
let flushTimer = null, flushWait = 20000, flushing = false, outUnsafe = false;
async function syncOutbox() {
  if (MODE !== 'remote') return;
  const n = await outbox.count(), code = codeStore.get();
  if (!n.wait && !n.dead) outUnsafe = false;
  $('#outbox').hidden = !(n.wait || n.dead) || state.screen !== 'home';
  $('#outboxText').textContent = [n.wait ? `아직 보내지 못한 사진 ${n.wait}장이 이 기기에 있어요. 인터넷이 연결되면 자동으로 보내요.` : '',
    n.dead ? `입장 코드가 끝나서 못 보낸 사진 ${n.dead}장이 있어요. 선생님께 새 코드를 받아 입장한 뒤 다시 보내 주세요.` : ''].filter(Boolean).join(' ');
  $('#btnOutSend').hidden = !n.wait && !(n.dead && code);
  $('#btnOutSend').textContent = n.dead && code ? `코드 ${code.code}(으)로 다시 보내기` : '지금 보내기';
  $('#btnOutClear').hidden = !n.dead;
}
async function flushOutbox(now) {
  if (MODE !== 'remote' || flushing) return;
  clearTimeout(flushTimer);
  if (now) flushWait = 20000;
  if (!state.sending) {
    flushing = true;
    try {
      const r = await outbox.flush();
      if (state.sendUid && r.sent.includes(state.sendUid) && !state.sent) showSent();
      else if (r.sent.length) toast(`밀린 사진 ${r.sent.length}장을 선생님께 보냈어요 ✦`);
      else if (now && r.error) toast(errorText(r.error));
      flushWait = r.error ? Math.min(300000, flushWait * 2) : 20000;      // 계속 실패하면 간격을 늘림 (최대 5분)
    } catch (e) { console.error(e); }
    flushing = false;
    syncOutbox();
  }
  flushTimer = setTimeout(flushOutbox, flushWait);
}

/* ---------- 입장 코드 ---------- */
function enterCode() {
  $('#codeInput').value = ''; $('#codeError').textContent = '';
  $('#codeHint').textContent = MODE === 'local' ? '선생님 모드에서 만든 숫자 4자리를 입력하세요.' : '선생님이 알려준 숫자 4자리예요.';
  setTimeout(() => $('#codeInput').focus(), 150);
}
async function submitCode(e) {
  e.preventDefault();
  const code = $('#codeInput').value.replace(/\D/g, '');
  if (code.length !== 4) { $('#codeError').textContent = '숫자 4자리를 입력해 주세요.'; return; }
  const btn = $('#btnCodeEnter'); btn.disabled = true; btn.textContent = '확인 중…'; $('#codeError').textContent = '';
  try {
    const j = await backend.checkCode(code);
    codeStore.set({ code, key: j.key, expiresAt: j.expiresAt });
    show('kind');
  } catch (err) { $('#codeError').textContent = errorText(err); $('#codeInput').select(); }
  finally { btn.disabled = false; btn.textContent = '입장하기 →'; }
}

/* ---------- STEP 1. 프레임(레이아웃) 선택 ---------- */
/* ---------- STEP 1-a. 컷 수 · 모양 고르기 (기본 프레임을 참고 이미지로 보여줌) ---------- */
/* 컷 수를 고르면(또는 다시 고르면) 그 컷 수의 기본 프레임을 기본으로 선택해 둠 */
function presetDefaultLayout() {
  const d = Object.values(LAYOUTS).find(X => X.kindId === state.kindId && !X.special);
  state.layoutId = d ? d.id : null; state.origLayoutId = null; state.layoutTab = 'default'; state.layoutPage = 0;
}
async function enterKind() {
  await BASE_FONTS_READY;
  await loadImageAssets();
  presetDefaultLayout();
  const grid = $('#kindGrid');
  grid.style.gridTemplateColumns = 'repeat(auto-fit,minmax(min(100%,170px),1fr))'; // 4가지 컷 수가 한눈에 (화면이 좁으면 2줄)
  if (!grid.children.length) {
    KINDS.forEach(K => {
      const ref = K.ref ? LAYOUTS[K.ref] : null;
      const has = Object.values(LAYOUTS).some(L => L.kindId === K.id);
      const b = document.createElement('button');
      b.className = 'layout-card'; b.dataset.id = K.id; b.type = 'button'; b.disabled = !has;
      b.innerHTML = `<div class="layout-thumb">${ref ? '<canvas></canvas>' : '<div style="display:grid;place-items:center;height:100%;color:var(--muted);font-size:14px">기본 프레임 준비 중</div>'}</div>
        <div class="layout-meta"><span class="chip">${K.cuts}컷</span><strong>${K.name}</strong><small>${K.sub}</small></div>
        <span class="check" aria-hidden="true">✓</span>`;
      if (ref) { renderFrame($('canvas', b), { L: ref, scale: 200 / ref.h, photos: samples().slice(0, ref.cuts), adjust: DEFAULT_ADJUST(), deco: DEFAULT_DECO() }); $('canvas', b).style.cssText = 'height:100%;width:auto;max-width:100%;margin:0 auto;display:block;object-fit:contain'; }
      b.addEventListener('click', () => { state.kindId = K.id; presetDefaultLayout(); syncKindCards(); });
      grid.appendChild(b);
    });
  }
  syncKindCards();
}
function syncKindCards() {
  $$('#kindGrid .layout-card').forEach(c => c.classList.toggle('selected', c.dataset.id === state.kindId));
  $('#btnKindNext').disabled = !state.kindId;
}

/* ---------- STEP 1-b. 고른 모양의 프레임 모아서 보기 (기본 + 그림 프레임) ---------- */
async function enterLayout() {
  await BASE_FONTS_READY;
  const K = kindById(state.kindId);
  await loadImageAssets(K ? K.id : undefined);
  if (!K) { show('kind'); return; }
  $('#layoutTitle').textContent = `${K.name} 프레임 고르기`;
  const grid = $('#layoutGrid');
  grid.innerHTML = '';
  const all = Object.values(LAYOUTS).filter(L => L.kindId === K.id);
  if (!all.some(L => L.id === state.layoutId)) state.layoutId = null;
  const list = [{ header: '기본 프레임' }, { note: '기본 버전은 가장 위에 있어요. 기본 버전만 나중에 글자를 넣거나 색을 바꿔 꾸밀 수 있어요.' }, ...all.filter(L => !L.special)];
  if (all.some(L => L.special)) {
    const tab = state.specialTab || 'xmas', picked = all.filter(L => L.special && (L.group || 'xmas') === tab);
    list.push({ header: '특별 프레임' }, { tabs: true }, ...(picked.length ? picked : [{ empty: '이 모양의 프레임이 아직 없어요' }]));
  }
  list.forEach(L => {
      if (L.header) { const h = document.createElement('h3'); h.className = 'layout-group'; h.textContent = L.header; h.style.cssText = 'grid-column:1/-1;margin:14px 0 0;font-size:15px;font-weight:700;color:var(--muted)'; grid.appendChild(h); return; }
      if (L.note) { const p = document.createElement('p'); p.style.cssText = 'grid-column:1/-1;color:var(--muted);font-size:14px;margin:0 0 6px'; p.textContent = L.note; grid.appendChild(p); return; }
      if (L.tabs) { grid.appendChild(specialTabBar()); return; }
      if (L.empty) { const p = document.createElement('p'); p.style.cssText = 'grid-column:1/-1;color:var(--muted);margin:8px 0'; p.textContent = L.empty; grid.appendChild(p); return; }
      const b = document.createElement('button');
      b.className = 'layout-card'; b.dataset.id = L.id; b.type = 'button';
      b.innerHTML = `<div class="layout-thumb"><canvas></canvas></div>
        <div class="layout-meta"><span class="chip">${L.cuts}컷</span><strong>${L.name}</strong><small>${L.sub}</small></div>
        <span class="check" aria-hidden="true">✓</span>`;
      const zb = document.createElement('button');
      zb.type = 'button'; zb.className = 'zoom-btn'; zb.textContent = '🔍 크게 보기';
      zb.addEventListener('click', e => { e.stopPropagation(); openZoom(L.id); });
      b.appendChild(zb);
      renderFrame($('canvas', b), { L, scale: 260 / L.h, photos: samples().slice(0, L.cuts), adjust: DEFAULT_ADJUST(), deco: DEFAULT_DECO() });
      $('canvas', b).style.cssText = 'height:100%;width:auto;max-width:100%;margin:0 auto;display:block;object-fit:contain';
      b.addEventListener('click', () => { state.layoutId = L.id; state.origLayoutId = L.special ? L.id : null; syncLayoutCards(); });
      grid.appendChild(b);
  });
  syncLayoutCards();
}
/* 프레임 고르기: 한 번에 한 장씩 보고 좌우 '이전/다음'으로 넘김 (스크롤 최소화) */
async function enterLayoutPaged(keepTab) {
  await BASE_FONTS_READY;
  const K = kindById(state.kindId);
  await loadImageAssets(K ? K.id : undefined);
  if (!K) { show('kind'); return; }
  $('#layoutTitle').textContent = `${K.name} 프레임 고르기`;
  const all = Object.values(LAYOUTS).filter(L => L.kindId === K.id);
  if (!all.some(L => L.id === state.layoutId)) state.layoutId = null;
  const groupOf = L => L.special ? (L.group || 'xmas') : 'default';
  if (state.layoutId && !keepTab) state.layoutTab = groupOf(LAYOUTS[state.layoutId]); // 탭을 직접 눌렀을 때는 그 탭을 유지
  const tab = state.layoutTab || 'default';
  const items = all.filter(L => groupOf(L) === tab);
  const isPh = document.body.classList.contains('phone'), PER = isPh ? Math.max(1, items.length) : 4, pages = Math.max(1, Math.ceil(items.length / PER)); // 한 화면에 4개씩
  let page = items.findIndex(L => L.id === state.layoutId);
  page = page < 0 ? Math.min(state.layoutPage || 0, pages - 1) : Math.floor(page / PER);
  state.layoutPage = page;

  const grid = $('#layoutGrid');
  grid.innerHTML = '';
  grid.style.gridTemplateColumns = '1fr';
  grid.style.justifyItems = 'center';

  const top = document.createElement('div');
  top.style.cssText = 'grid-column:1/-1;width:100%;display:flex;flex-direction:column;align-items:center;gap:10px';
  const tabs = document.createElement('div');
  tabs.style.cssText = 'display:flex;gap:8px;flex-wrap:wrap;justify-content:center';
  [['default', '기본 프레임'], ['xmas', '특별 · 크리스마스'], ['grad', '특별 · 졸업식'], ['normal', '특별 · 노말']].forEach(([id, name]) => {
    const on = tab === id, t = document.createElement('button');
    t.type = 'button'; t.textContent = name;
    t.style.cssText = `padding:8px 16px;border-radius:999px;font-weight:700;cursor:pointer;border:2px solid ${on ? '#C98B88' : '#E5DADA'};background:${on ? '#EBC4C2' : '#fff'}`;
    t.addEventListener('click', () => { state.layoutTab = id; state.layoutPage = 0; enterLayoutPaged(true); });
    tabs.appendChild(t);
  });
  top.appendChild(tabs);
  const hint = document.createElement('p');
  hint.style.cssText = 'margin:0;color:var(--muted);font-size:14px;text-align:center';
  hint.textContent = tab === 'grad' ? '졸업 증서 프레임은 보정 다음 단계에서 이름·날짜를 넣을 수 있어요' : '기본 버전만 프레임 색을 바꾸거나 문구를 수정할 수 있어요';
  top.appendChild(hint);
  grid.appendChild(top);

  const row = document.createElement('div');
  row.style.cssText = 'display:flex;align-items:center;justify-content:center;gap:12px;width:100%';
  const nav = (label, disabled, to) => {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'btn btn-ghost'; b.textContent = label; b.disabled = disabled;
    b.addEventListener('click', () => { state.layoutPage = to; enterLayoutPaged(true); });
    return b;
  };
  if (!isPh) row.appendChild(nav('← 이전', page <= 0, page - 1));
  const chunk = items.slice(page * PER, page * PER + PER);
  const cards = document.createElement('div');
  cards.className = 'pg-cards';
  cards.style.cssText = 'display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,130px),1fr));gap:10px;flex:1;min-width:0';
  chunk.forEach(L => {
    const b = document.createElement('button');
    b.className = 'layout-card'; b.dataset.id = L.id; b.type = 'button'; b.style.width = '100%';
    b.innerHTML = `<div class="layout-thumb"><canvas></canvas></div>
      <div class="layout-meta"><span class="chip">${L.cuts}컷</span><strong>${L.name}</strong><small>${L.sub}</small></div>
      <span class="check" aria-hidden="true">✓</span>`;
    const zb = document.createElement('button');
    zb.type = 'button'; zb.className = 'zoom-btn'; zb.textContent = '🔍 크게 보기';
    zb.addEventListener('click', e => { e.stopPropagation(); openZoom(L.id); });
    b.appendChild(zb);
    renderFrame($('canvas', b), { L, scale: 200 / L.h, photos: samples().slice(0, L.cuts), adjust: DEFAULT_ADJUST(), deco: DEFAULT_DECO() });
    $('canvas', b).style.cssText = 'height:100%;width:auto;max-width:100%;margin:0 auto;display:block;object-fit:contain';
    b.addEventListener('click', () => { state.layoutId = L.id; state.origLayoutId = L.special ? L.id : null; syncLayoutCards(); });
    cards.appendChild(b);
  });
  row.appendChild(cards);
  if (!chunk.length) {
    const p = document.createElement('p');
    p.style.cssText = 'color:var(--muted);margin:24px 0'; p.textContent = '이 탭에는 프레임이 아직 없어요';
    row.appendChild(p);
  }
  if (!isPh) row.appendChild(nav('다음 →', page >= pages - 1, page + 1));
  grid.appendChild(row);

  const info = document.createElement('p');
  info.style.cssText = 'grid-column:1/-1;margin:0;color:var(--muted);font-size:14px';
  info.textContent = (!isPh && items.length) ? `${page + 1} / ${pages}` : '';
  grid.appendChild(info);
  syncLayoutCards();
}
function specialTabBar() {
  const bar = document.createElement('div');
  bar.style.cssText = 'grid-column:1/-1;display:flex;gap:8px;margin:4px 0 6px';
  [['xmas', '크리스마스'], ['grad', '졸업식'], ['normal', '노말']].forEach(([id, name]) => {
    const on = (state.specialTab || 'xmas') === id;
    const t = document.createElement('button');
    t.type = 'button'; t.textContent = name;
    t.style.cssText = `padding:8px 18px;border-radius:999px;font-weight:700;cursor:pointer;border:2px solid ${on ? '#C98B88' : '#E5DADA'};background:${on ? '#EBC4C2' : '#fff'}`;
    t.addEventListener('click', () => { state.specialTab = id; enterLayout(); });
    bar.appendChild(t);
  });
  return bar;
}
function syncLayoutCards() {
  $$('.layout-card').forEach(c => c.classList.toggle('selected', c.dataset.id === state.layoutId));
  $('#btnLayoutNext').disabled = !state.layoutId;
}

/* ---------- STEP 2. 카메라 & 8장 연속 촬영 ---------- */
const cam = { stream: null, facing: 'user', mirror: true, demo: false };
let shootToken = 0;      // 촬영 중단(초기화) 감지용
let wakeLock = null;
function stopCamera() {
  if (cam.stream) cam.stream.getTracks().forEach(t => t.stop());
  cam.stream = null; const v = $('#video'); if (v) v.srcObject = null;
}
async function startCamera() {
  stopCamera();
  $('#camError').hidden = true;
  if (!navigator.mediaDevices?.getUserMedia) throw new Error('unsupported');
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: false, video: { facingMode: cam.facing, width: { ideal: 1920 }, height: { ideal: 1080 } }
  });
  cam.stream = stream;
  const v = $('#video'); v.srcObject = stream; await v.play().catch(() => {});
  const st = stream.getVideoTracks()[0].getSettings();
  cam.mirror = st.facingMode ? st.facingMode === 'user' : cam.facing === 'user'; // 노트북 웹캠은 facingMode가 없음 → 미러
  v.classList.toggle('mirror', cam.mirror);
  try {
    const devs = await navigator.mediaDevices.enumerateDevices();
    $('#btnSwitchCam').hidden = devs.filter(d => d.kind === 'videoinput').length < 2;
  } catch (e) { $('#btnSwitchCam').hidden = true; }
  await new Promise(r => (v.videoWidth ? r() : v.addEventListener('loadedmetadata', r, { once: true })));
  fitViewfinder();
}
/* 휴대폰 촬영: 화면 회전 잠금은 유지하고, 카메라 화면을 90도 돌려 '가로로 눕혀' 보이게 하고 비율을 지키면서 최대한 크게 */
function fitPhoneCamera() {
  const body = $('#viewfinder').parentElement;
  const inShoot = document.body.classList.contains('phone') && state.screen === 'shoot';
  if (!inShoot) { ['--vfw', '--vfh'].forEach(p => body.style.removeProperty(p)); ['position', 'left', 'top', 'width', 'height', 'transform'].forEach(p => body.style.removeProperty(p)); return; }
  const v = $('#video');
  const r = cam.demo ? 3 / 4 : (v.videoWidth && v.videoHeight ? v.videoWidth / v.videoHeight : 9 / 16);
  const pad = 14, W = window.innerWidth, H = window.innerHeight;
  let vfw = W - pad * 2, vfh = vfw / r;     // 로컬 가로 = 화면 세로 방향
  const maxH = H - pad * 2;                  // 로컬 세로 = 화면 가로 방향
  if (vfh > maxH) { vfh = maxH; vfw = vfh * r; }
  body.style.setProperty('--vfw', vfw.toFixed(1) + 'px');
  body.style.setProperty('--vfh', vfh.toFixed(1) + 'px');
  // 카메라 박스 전체를 실제 보이는 화면 크기로 고정하고, 화면 중심에서 90도 회전 (vw/svh 단위 대신 실측값 사용)
  Object.assign(body.style, { position: 'fixed', left: '0px', top: '0px', width: W + 'px', height: H + 'px', transform: 'rotate(90deg)' });
}
function fitViewfinder() {
  // 뷰파인더 비율 = 카메라 비율, 사진에 실제로 들어갈 영역(크롭 가이드)을 표시
  const v = $('#video'), vf = $('#viewfinder');
  const vw = cam.demo ? 4 : (v.videoWidth || 16), vh = cam.demo ? 3 : (v.videoHeight || 9);
  vf.style.aspectRatio = `${vw} / ${vh}`;
  const s = layout().slots[0], slotR = s.w / s.h, camR = vw / vh;
  const g = $('#cropGuide');
  if (slotR > camR) { g.style.width = '100%'; g.style.height = `${(camR / slotR) * 100}%`; }
  else { g.style.height = '100%'; g.style.width = `${(slotR / camR) * 100}%`; }
  placeCutOverlay();
}
function enterShoot() {
  const again = state.shootingFor === 'B';
  $('#shootTitle').textContent = again ? '다시 찍기 · 마지막 기회!' : '8장 연속 촬영';
  $('#shootSub').textContent = `한 컷마다 ${COUNTDOWN_SEC}초 카운트다운 후 찰칵! 네모 안이 사진에 들어가요.`;
  resetShootUI();
  setCutOverlay(0);
  $('#shootIntro').hidden = false;
  cam.demo = false;
  startCamera().catch(err => {
    console.warn('camera error', err);
    const msg = err && err.name === 'NotAllowedError' ? '카메라 권한이 거부되었어요. 주소창 옆 🔒 아이콘에서 카메라를 "허용"으로 바꿔 주세요.'
      : err && err.name === 'NotFoundError' ? '연결된 카메라를 찾지 못했어요.'
      : '이 브라우저에서 카메라를 열 수 없어요. (https 주소인지 확인해 주세요)';
    $('#camErrorMsg').textContent = msg; $('#camError').hidden = false;
  });
}
function resetShootUI() {
  const segs = $('#progressSegs'), roll = $('#filmRoll');
  segs.innerHTML = ''; roll.innerHTML = '';
  for (let i = 0; i < SHOTS_PER_SET; i++) {
    segs.insertAdjacentHTML('beforeend', '<span></span>');
    roll.insertAdjacentHTML('beforeend', `<div class="roll-cell"><span>${i + 1}</span></div>`);
  }
  $('#shotCounter').textContent = `00 / ${String(SHOTS_PER_SET).padStart(2, '0')}`;
  $('#countdown').textContent = ''; $('#countdown').classList.remove('tick');
  $('#remainLabel').textContent = `남은 촬영 ${SHOTS_PER_SET}장`;
}
function captureFrame(index) {
  if (cam.demo) { const src = samples()[(index + (state.shootingFor === 'B' ? 3 : 0)) % 8]; const c = mkCanvas(src.width, src.height); c.getContext('2d').drawImage(src, 0, 0); return c; }
  const v = $('#video'); const vw = v.videoWidth, vh = v.videoHeight;
  const r = Math.min(1, MAX_CAPTURE_SIDE / Math.max(vw, vh));
  const c = mkCanvas(vw * r, vh * r);
  c.getContext('2d').drawImage(v, 0, 0, c.width, c.height); // 미러 없이 = 원본 방향으로 저장
  return c;
}
function makeThumb(canvas) {
  const t = mkCanvas(320, 320 * canvas.height / canvas.width);
  t.getContext('2d').drawImage(canvas, 0, 0, t.width, t.height);
  return t.toDataURL('image/jpeg', .78);
}
/* 카운트다운 중 '지금 찍기': 남은 초를 건너뛰고 바로 촬영 */
/* 찍힌 사진을 카메라 화면 위에 잠깐(0.5초) 보여줘 실제로 어떻게 찍혔는지 확인 */
function showShotPreview(canvas) {
  const img = $('#shotPreview'); if (!img) return;
  const t = mkCanvas(720, 720 * canvas.height / canvas.width);
  t.getContext('2d').drawImage(canvas, 0, 0, t.width, t.height);
  img.src = t.toDataURL('image/jpeg', .85); img.hidden = false;
}
let shootNow = false, skipWait = null;
function waitSkippable(ms) {
  return new Promise(res => {
    const id = setTimeout(() => { skipWait = null; res(); }, ms);
    skipWait = () => { clearTimeout(id); skipWait = null; res(); };
  });
}
async function runShooting() {
  const token = ++shootToken;
  initAudio();
  document.body.classList.add('capturing');
  $('#shootIntro').hidden = true;
  try { wakeLock = await navigator.wakeLock?.request('screen'); } catch (e) { wakeLock = null; }
  const shots = [];
  const cd = $('#countdown');
  for (let i = 0; i < SHOTS_PER_SET; i++) {
    $('#shotCounter').textContent = `${String(i + 1).padStart(2, '0')} / ${String(SHOTS_PER_SET).padStart(2, '0')}`;
    $$('#progressSegs span').forEach((s, k) => { s.classList.toggle('done', k < i); s.classList.toggle('now', k === i); });
    setCutOverlay(i % layout().cuts);
    for (let t = COUNTDOWN_SEC; t >= 1; t--) {
      if (token !== shootToken) return null;
      cd.textContent = t; cd.classList.remove('tick'); void cd.offsetWidth; cd.classList.add('tick');
      cd.classList.toggle('hot', t <= 3);
      if (t <= 3) beep(t === 1 ? 1046 : 784, .09, .12);
      await waitSkippable(1000);
      if (shootNow) break;
    }
    shootNow = false;
    if (token !== shootToken) return null;
    cd.textContent = ''; cd.classList.remove('hot');
    const canvas = captureFrame(i);
    shutterSound();
    const fl = $('#flash'); fl.classList.remove('go'); void fl.offsetWidth; fl.classList.add('go');
    showShotPreview(canvas);
    await sleep(500);
    $('#shotPreview').hidden = true;
    const thumb = makeThumb(canvas);
    shots.push({ canvas, thumb });
    const cell = $$('#filmRoll .roll-cell')[i];
    cell.innerHTML = `<img src="${thumb}" alt="${i + 1}번째 사진"><span>${i + 1}</span>`; cell.classList.add('filled');
    $$('#progressSegs span')[i].classList.add('done');
    $('#remainLabel').textContent = i + 1 < SHOTS_PER_SET ? `남은 촬영 ${SHOTS_PER_SET - i - 1}장` : '촬영 완료!';
    await sleep(700);
  }
  document.body.classList.remove('capturing');
  try { await wakeLock?.release(); } catch (e) {}
  return shots;
}
async function onShootStart() {
  if (!cam.stream && !cam.demo) { toast('카메라가 아직 준비되지 않았어요'); return; }
  const shots = await runShooting();
  if (!shots) return; // 중간에 초기화됨
  if (state.shootingFor === 'A') { state.setA = shots; show('review'); }
  else { state.setB = shots; state.compareChoice = null; show('compare'); }
}

/* ---------- STEP 3. 재촬영 여부 & A/B 세트 비교 ---------- */
function thumbsHTML(set) { return set.map((s, i) => `<div class="mini-thumb"><img src="${s.thumb}" alt=""><span>${i + 1}</span></div>`).join(''); }
function enterReview() {
  $('#reviewGrid').innerHTML = thumbsHTML(state.setA);
  $('#btnRetake').disabled = state.retakeUsed;
}
function enterCompare() {
  $('#compareGridA').innerHTML = thumbsHTML(state.setA);
  $('#compareGridB').innerHTML = thumbsHTML(state.setB);
  syncCompare();
}
function syncCompare() {
  $$('.compare-card').forEach(c => { const on = c.dataset.set === state.compareChoice; c.classList.toggle('selected', on); c.setAttribute('aria-pressed', on); });
  $('#btnCompareConfirm').disabled = !state.compareChoice;
  $('#btnCompareConfirm').textContent = state.compareChoice ? `${state.compareChoice === 'A' ? '처음 찍은' : '다시 찍은'} 사진으로 결정하기` : '사용할 세트를 골라주세요';
}
/* 세트 영구 폐기: 캔버스 메모리를 0으로 만들고 모든 참조를 null 처리 */
function destroySet(set) {
  if (!set) return;
  for (let i = 0; i < set.length; i++) {
    const s = set[i];
    if (s && s.canvas) { s.canvas.width = 0; s.canvas.height = 0; s.canvas = null; s.thumb = null; }
    set[i] = null;
  }
  set.length = 0;
}
function confirmSet(which) {
  // which: 'A' | 'B'  → 선택된 세트만 confirmed로 이동, 나머지는 즉시 폐기
  const keep = which === 'A' ? state.setA : state.setB;
  const drop = which === 'A' ? state.setB : state.setA;
  if (!keep || keep.length !== SHOTS_PER_SET) { toast('사진 세트를 찾을 수 없어요'); return; }
  destroySet(drop);
  state.setA = null; state.setB = null;   // 원본 참조 끊기 (keep 배열은 confirmed가 단독 보유)
  state.confirmed = keep;
  state.compareChoice = null;
  state.selection = [];
  show('pick');
}

/* ---------- STEP 4. 사진 고르기 (클릭 순서 = 슬롯 순서) ---------- */
function enterPick() {
  const L = layout();
  $('#pickNeed').textContent = L.cuts;
  $('#pickOrderHint').textContent = L.kind === 'grid' ? '왼쪽 위 → 오른쪽 위 → 왼쪽 아래 → 오른쪽 아래' : '위에서 아래 순서';
  const grid = $('#pickGrid'); grid.innerHTML = '';
  state.confirmed.forEach((s, i) => {
    const b = document.createElement('button'); b.type = 'button'; b.className = 'pick-thumb'; b.dataset.idx = i;
    b.innerHTML = `<img src="${s.thumb}" alt="${i + 1}번 사진"><span class="badge"></span><span class="idx">${i + 1}</span>`;
    b.addEventListener('click', () => togglePick(i));
    grid.appendChild(b);
  });
  syncPick();
}
function togglePick(idx) {
  const need = layout().cuts, pos = state.selection.indexOf(idx);
  if (pos >= 0) state.selection.splice(pos, 1);          // 해제 → 뒤 번호들이 자동으로 한 칸씩 당겨짐
  else if (state.selection.length < need) state.selection.push(idx);
  else { toast(`${need}장까지 고를 수 있어요. 바꾸려면 먼저 하나를 눌러 해제하세요`); const el = $(`.pick-thumb[data-idx="${idx}"]`); el.classList.remove('shake'); void el.offsetWidth; el.classList.add('shake'); return; }
  syncPick();
}
function syncPick() {
  const need = layout().cuts;
  $$('.pick-thumb').forEach(el => {
    const order = state.selection.indexOf(+el.dataset.idx);
    el.classList.toggle('selected', order >= 0);
    $('.badge', el).textContent = order >= 0 ? order + 1 : '';
  });
  $('#pickCount').textContent = `${state.selection.length} / ${need}`;
  $('#btnPickNext').disabled = state.selection.length !== need;
  scheduleRender('pick', () => renderFrame($('#pickPreview'), { L: layout(), scale: previewScale(layout()), photos: slotPhotos(), adjust: DEFAULT_ADJUST(), deco: state.deco, preview: true }));
}

/* ---------- STEP 5. 보정 ---------- */
function enterAdjust() { syncAdjustUI(); renderAdjustTiles(); renderAdjust(); }
function syncAdjustUI() {
  const a = state.adjust;
  $('#tglSoft').setAttribute('aria-pressed', a.soft); $('#tglMono').setAttribute('aria-pressed', a.mono);
  $('#tglSoft .tgl-state').textContent = a.soft ? 'ON' : 'OFF'; $('#tglMono .tgl-state').textContent = a.mono ? 'ON' : 'OFF';
  [['rngBright', 'brightness'], ['rngSat', 'saturation'], ['rngCon', 'contrast']].forEach(([id, k]) => {
    const r = $('#' + id); r.value = a[k];
    $(`output[for="${id}"]`).textContent = (a[k] > 0 ? '+' : '') + a[k];
    const pct = (a[k] - r.min) / (r.max - r.min) * 100; r.style.setProperty('--fill', pct + '%');
  });
  $('#rngSat').disabled = a.mono; $('#rngSat').closest('.slider').classList.toggle('disabled', a.mono);
  const on = !a.mono && Object.keys(WATERCOLOR).every(k => a[k] === WATERCOLOR[k]);
  $('#btnWatercolor').textContent = on ? '✓ 수채화 느낌 적용됨' : '수채화 느낌 적용하기';
}
function renderAdjust() {
  scheduleRender('adjust', () => renderFrame($('#adjustPreview'), { L: layout(), scale: previewScale(layout()), photos: slotPhotos(), adjust: state.adjust, deco: state.deco }));
}
function renderAdjustTiles() { // 토글 버튼 안의 작은 '필터 미리보기'
  const src = state.confirmed[state.selection[0]].canvas;
  [['#tglSoft canvas', { ...DEFAULT_ADJUST(), soft: true }], ['#tglMono canvas', { ...DEFAULT_ADJUST(), mono: true }]].forEach(([sel, a]) => {
    const c = $(sel), p = processPhoto(src, 120, 120, a); c.width = 120; c.height = 120; c.getContext('2d').drawImage(p, 0, 0);
  });
}

/* ---------- STEP 6. 꾸미기 ---------- */
let decoBuilt = false;
/* 꾸미기(스타일·색·글자)를 쓰면 특별 프레임은 같은 컷 수의 기본 프레임으로 바뀌고, 원래 특별 프레임은 기억해 둠 */
function leaveSpecialFrame() {
  const L = layout();
  if (!L.special) return;
  const base = Object.values(LAYOUTS).find(X => X.kindId === L.kindId && !X.special);
  if (!base) return;
  state.origLayoutId = L.id; state.layoutId = base.id;
  enterDecorate();
}
function restoreSpecialFrame() {
  if (!state.origLayoutId) return;
  state.layoutId = state.origLayoutId; state.deco = DEFAULT_DECO();
}
async function enterDecorate() {
  if (!decoBuilt) {
    decoBuilt = true;
    const sg = $('#styleGrid');
    Object.entries(STYLES).forEach(([id, st]) => {
      const b = document.createElement('button'); b.type = 'button'; b.className = 'style-card'; b.dataset.id = id;
      b.innerHTML = `<div class="style-thumb"><canvas></canvas></div><span>${st.name}</span>`;
      b.addEventListener('click', () => { leaveSpecialFrame(); state.deco.style = id; state.deco.color = st.color; syncDeco(); });
      sg.appendChild(b);
    });
    const sw = $('#swatches');
    COLORS.forEach(c => {
      const b = document.createElement('button'); b.type = 'button'; b.className = 'swatch'; b.dataset.hex = c.hex;
      b.style.setProperty('--sw', c.hex); b.title = c.name; b.setAttribute('aria-label', c.name);
      b.innerHTML = `<i></i><span>${c.name}</span>`;
      b.addEventListener('click', () => { leaveSpecialFrame(); state.deco.color = c.hex; syncDeco(); });
      sw.appendChild(b);
    });
    const fl = $('#fontList');
    FONTS.forEach(f => {
      const b = document.createElement('button'); b.type = 'button'; b.className = 'font-chip'; b.dataset.id = f.id;
      b.innerHTML = `<b style="font-family:'${f.id}';font-weight:${f.weight}">가나다 Abc</b><span>${f.label}</span>`;
      b.addEventListener('click', () => { leaveSpecialFrame(); state.deco.font = f.id; syncDeco(); });
      fl.appendChild(b);
    });
  }
  // 스타일 썸네일은 '내가 고른 사진'으로 그려서 보여줌
  await BASE_FONTS_READY;
  // 스타일 썸네일은 항상 '기본 프레임'으로 그림 (특별 프레임이 섞여 들어가지 않게)
  const cur = layout(), L = cur.special ? (Object.values(LAYOUTS).find(X => X.kindId === cur.kindId && !X.special) || cur) : cur, photos = slotPhotos();
  $$('.style-card').forEach(b => {
    const st = STYLES[b.dataset.id];
    renderFrame($('canvas', b), { L, scale: 150 / L.h, photos, adjust: state.adjust, deco: { ...state.deco, style: b.dataset.id, color: st.color, text: '' } });
  });
  $('#captionInput').value = state.deco.text;
  syncDeco();
}
async function syncDeco() {
  const d = state.deco;
  $$('.style-card').forEach(b => b.classList.toggle('selected', b.dataset.id === d.style));
  $$('.swatch').forEach(b => b.classList.toggle('selected', b.dataset.hex.toLowerCase() === d.color.toLowerCase()));
  $$('.font-chip').forEach(b => b.classList.toggle('selected', b.dataset.id === d.font));
  $('#captionCount').textContent = `${[...d.text].length} / 20`;
  $('#btnDecoRestore').hidden = !state.origLayoutId || state.layoutId === state.origLayoutId;
  const f = fontById(d.font);
  await ensureFont(f.id, f.weight, d.text || '가');
  scheduleRender('deco', () => renderFrame($('#decoPreview'), { L: layout(), scale: previewScale(layout()), photos: slotPhotos(), adjust: state.adjust, deco: state.deco, stickers: state.stickers }));
}

/* ---------- STEP 5-b. 보정 후 프레임 결정 (특별 프레임 그대로 / 기본 프레임으로 바꾸고 꾸미기) ---------- */
function enterFrameChoice() {
  const cur = layout();
  const L = cur.special ? cur : (LAYOUTS[state.origLayoutId] || cur);   // 기본 프레임을 꾸미는 중이면 원래 특별 프레임을 보여줌
  const base = Object.values(LAYOUTS).find(X => X.kindId === L.kindId && !X.special);
  $('#frameName').textContent = `${L.name} · ${L.sub}`;
  $('#frameDefaultName').textContent = base ? `${base.name} · 글자와 색을 바꿔 꾸밀 수 있어요` : '기본 프레임 준비 중';
  $('#btnFrameDefault').disabled = !base;
  buildFieldInputs(L);
  drawFrameChoice(L);
}
function drawFrameChoice(L) {
  scheduleRender('frame', () => renderFrame($('#framePreview'), { L, scale: previewScale(L), photos: slotPhotos(), adjust: state.adjust, deco: state.deco, preview: true }));
}
/* 졸업 증서: 이름·날짜·번호 입력칸 (그 프레임에 있는 줄만 보여줌) */
function buildFieldInputs(L) {
  const box = $('#frameFields'), rows = $('#frameFieldRows');
  box.hidden = !L.fields?.length; rows.innerHTML = ''; if (box.hidden) return;
  L.fields.forEach(({ key }) => {
    const info = FIELD_INFO[key], lab = document.createElement('label'), inp = document.createElement('input');
    lab.style.cssText = 'display:grid;gap:6px;font-weight:700;font-size:14px';
    inp.className = 'text-input'; inp.type = info.type; inp.id = 'field_' + key; inp.value = state.fields[key]; inp.autocomplete = 'off';
    if (info.max) inp.maxLength = info.max; if (info.hint) inp.placeholder = info.hint;
    inp.addEventListener('input', () => { state.fields[key] = inp.value; ensureFont(FIELD_FONT, 400, fieldText(key, inp.value)).then(() => drawFrameChoice(L)); });
    lab.append(info.label, inp); rows.appendChild(lab);
  });
  const all = L.fields.map(f => fieldText(f.key, state.fields[f.key])).join('') + '0123456789. ';
  ensureFont(FIELD_FONT, 400, all).then(() => drawFrameChoice(L));
}
/* 특별 프레임 → 같은 컷 수의 기본 프레임으로 (원래 특별 프레임은 기억해 둠 → '되돌리기'로 복귀) */
function switchToDefault() {
  const L = layout();
  if (!L.special) return true;
  const base = Object.values(LAYOUTS).find(X => X.kindId === L.kindId && !X.special);
  if (!base) return false;
  state.origLayoutId = L.id; state.layoutId = base.id;
  return true;
}

/* ---------- STEP 7. 스티커 붙이기 (끌어서 이동 · 모서리로 크기 · 위 손잡이로 회전 · 휴지통) ---------- */
let stickerGridBuilt = false, selectedStk = null, drag = null, stkSeq = 0;
const stkSize = () => { const s = layout().slots[0]; return Math.round(Math.min(s.w, s.h) * .55); };
const stkLimits = () => { const L = layout(); return { min: Math.round(L.w * .06), max: Math.round(L.w * 1.1) }; };

async function enterSticker() {
  if (!stickerGridBuilt) {
    stickerGridBuilt = true;
    await BASE_FONTS_READY;
    const g = $('#stickerGrid');
    STICKERS.forEach(t => {
      const b = document.createElement('button'); b.type = 'button'; b.className = 'sticker-btn'; b.title = t.name; b.setAttribute('aria-label', t.name + ' 스티커 추가');
      b.appendChild(stickerCanvas(t.id, 128)); b.insertAdjacentHTML('beforeend', `<span>${t.name}</span>`);
      b.addEventListener('click', () => addSticker(t.id));
      g.appendChild(b);
    });
  }
  await BASE_FONTS_READY;
  renderFrame($('#stkPreview'), { L: layout(), scale: previewScale(layout()), photos: slotPhotos(), adjust: state.adjust, deco: state.deco, stickers: [] });
  selectedStk = null; renderStickerLayer();
}
function addSticker(type) {
  if (state.stickers.length >= MAX_STICKERS) { toast(`스티커는 ${MAX_STICKERS}개까지 붙일 수 있어요`); return; }
  const L = layout(), n = state.stickers.length, slot = L.slots[n % L.slots.length];
  const off = (Math.floor(n / L.slots.length) % 4) * 28;
  const st = { id: 's' + (++stkSeq), type, x: slot.x + slot.w / 2 + off, y: slot.y + slot.h / 2 + off, size: stkSize(), rot: 0 };
  state.stickers.push(st); selectedStk = st.id; renderStickerLayer();
}
function stickerEl(st) {
  const el = document.createElement('div');
  el.className = 'stk' + (st.id === selectedStk ? ' selected' : ''); el.dataset.id = st.id;
  el.appendChild(stickerCanvas(st.type, 300));
  el.insertAdjacentHTML('beforeend', '<span class="stk-h rot" data-mode="rot" aria-hidden="true">↻</span><span class="stk-h size" data-mode="size" aria-hidden="true">⤡</span>');
  positionSticker(el, st);
  el.addEventListener('pointerdown', e => startDrag(e, st, e.target.dataset.mode || 'move'));
  return el;
}
function positionSticker(el, st) {
  const L = layout();
  el.style.left = (st.x / L.w * 100) + '%'; el.style.top = (st.y / L.h * 100) + '%';
  el.style.width = (st.size / L.w * 100) + '%';
  el.style.transform = `translate(-50%, -50%) rotate(${st.rot}rad)`;
}
function renderStickerLayer() {
  const layer = $('#stkLayer'); layer.innerHTML = '';
  state.stickers.forEach(st => layer.appendChild(stickerEl(st)));
  const has = !!selectedStk;
  $$('#stkTools button').forEach(b => { b.disabled = !has; });
  $('#stkCount').textContent = `${state.stickers.length} / ${MAX_STICKERS}`;
  $('#btnStkClear').disabled = !state.stickers.length;
}
const findStk = id => state.stickers.find(s => s.id === id);
function selectSticker(id) {
  selectedStk = id;
  const i = state.stickers.findIndex(s => s.id === id);
  if (i >= 0 && i !== state.stickers.length - 1) state.stickers.push(...state.stickers.splice(i, 1)); // 고른 스티커를 맨 앞으로
  renderStickerLayer();
}
function startDrag(e, st, mode) {
  e.preventDefault(); e.stopPropagation();
  if (selectedStk !== st.id) selectSticker(st.id);
  const r = $('#stkLayer').getBoundingClientRect(), k = layout().w / r.width;
  drag = { id: st.id, mode, k, sx: e.clientX, sy: e.clientY, ox: st.x, oy: st.y,
    cx: r.left + st.x / k, cy: r.top + st.y / k, el: $(`.stk[data-id="${st.id}"]`) };
  if (mode === 'move') $('#stkTrash').classList.add('show');
}
function overTrash(e) { const t = $('#stkTrash').getBoundingClientRect(); return e.clientX >= t.left && e.clientX <= t.right && e.clientY >= t.top && e.clientY <= t.bottom; }
function onDragMove(e) {
  if (!drag) return;
  const st = findStk(drag.id); if (!st) return;
  const { min, max } = stkLimits();
  if (drag.mode === 'move') {
    st.x = drag.ox + (e.clientX - drag.sx) * drag.k; st.y = drag.oy + (e.clientY - drag.sy) * drag.k;
    const hot = overTrash(e); $('#stkTrash').classList.toggle('hot', hot); drag.el.classList.toggle('to-trash', hot);
  } else if (drag.mode === 'size') {
    const d = Math.hypot(e.clientX - drag.cx, e.clientY - drag.cy);
    st.size = Math.max(min, Math.min(max, d * Math.SQRT2 * drag.k));
  } else if (drag.mode === 'rot') {
    st.rot = Math.atan2(e.clientY - drag.cy, e.clientX - drag.cx) + Math.PI / 2;
    const snap = Math.round(st.rot / (Math.PI / 2)) * (Math.PI / 2); if (Math.abs(st.rot - snap) < .08) st.rot = snap; // 똑바른 각도에 살짝 붙음
  }
  positionSticker(drag.el, st);
}
function onDragEnd(e) {
  if (!drag) return;
  const st = findStk(drag.id), L = layout();
  if (drag.mode === 'move' && overTrash(e)) { deleteSticker(drag.id); toast('스티커를 버렸어요 🗑'); }
  else if (st) { st.x = Math.max(0, Math.min(L.w, st.x)); st.y = Math.max(0, Math.min(L.h, st.y)); positionSticker(drag.el, st); }
  $('#stkTrash').classList.remove('show', 'hot');
  drag = null;
}
function deleteSticker(id) { state.stickers = state.stickers.filter(s => s.id !== id); if (selectedStk === id) selectedStk = null; renderStickerLayer(); }
function stkTool(act) {
  const st = findStk(selectedStk); if (!st) return;
  const { min, max } = stkLimits();
  if (act === 'smaller') st.size = Math.max(min, st.size * .85);
  if (act === 'bigger') st.size = Math.min(max, st.size * 1.15);
  if (act === 'rotate') st.rot += Math.PI / 12;
  if (act === 'copy') { if (state.stickers.length >= MAX_STICKERS) { toast(`스티커는 ${MAX_STICKERS}개까지예요`); return; } const c = { ...st, id: 's' + (++stkSeq), x: st.x + 30, y: st.y + 30 }; state.stickers.push(c); selectedStk = c.id; }
  if (act === 'delete') { deleteSticker(st.id); return; }
  renderStickerLayer();
}

/* ---------- STEP 8. 최종 합성 & 전송 ---------- */
/* 인쇄 장수 고르기 (1 ~ MAX_COPIES) */
function renderCopies() {
  state.copies = Math.max(1, Math.min(state.copies || 1, MAX_COPIES));
  $('#copyCount').textContent = state.copies;
  $('#copyMinus').disabled = state.copies <= 1;
  $('#copyPlus').disabled = state.copies >= MAX_COPIES;
  $('#copyHint').textContent = `같은 사진을 ${state.copies}장 인쇄해요 (최대 ${MAX_COPIES}장)`;
}
async function enterSend() {
  if (state.sendUid && !state.sent) { outbox.remove(state.sendUid); state.sendUid = null; }   // 고친 새 사진을 보낼 거라 예전 것은 비움
  $('#sendFail').hidden = true;
  renderCopies();
  $('#sendReady').hidden = false; $('#sendDone').hidden = true;
  $('#sendStatus').textContent = ''; $('#sendProgress').hidden = true; $('#sendBar').style.width = '0%';
  $('#demoNotice').hidden = MODE !== 'local' || SAVE_ONLY;
  $('#btnSend').disabled = true; $('#btnSend').textContent = '완성본 만드는 중…';
  const f = fontById(state.deco.font);
  await Promise.all([BASE_FONTS_READY, ensureFont(f.id, f.weight, state.deco.text || '가'), ensureFont(FIELD_FONT, 400, Object.values(state.fields).join('') + '0123456789. ')]);
  const L = layout(), c = document.createElement('canvas');
  renderFrame(c, { L, scale: EXPORT_SCALE, photos: slotPhotos(), adjust: state.adjust, deco: state.deco, stickers: state.stickers });
  // 선생님께 보내기: JPEG로 용량을 줄임 / 저장 모드: PNG로 저장 (PDF는 저장할 때 따로 만듦)
  const blob = await new Promise(r => c.toBlob(r, SAVE_ONLY ? 'image/png' : 'image/jpeg', 0.92));
  c.width = c.height = 0;
  if (state.finalUrl) URL.revokeObjectURL(state.finalUrl);
  state.finalBlob = blob; state.finalUrl = URL.createObjectURL(blob);
  $('#sendImg').src = state.finalUrl; $('#doneImg').src = state.finalUrl;
  $('#btnSend').disabled = false; $('#btnSend').innerHTML = '선생님께 보내기 <span aria-hidden="true">→</span>';
  $('#btnSavePng').disabled = false; $('#btnSavePdf').disabled = false;
}
/* 파일 저장: 아티팩트 안에서는 claude 저장 기능을, 깃허브 등 일반 사이트에서는 다운로드 링크를 씀 */
async function downloadBlob(blob, name) {
  let dl = null;
  try { dl = window.claude ? await window.claude.use('downloads') : null; } catch (e) { dl = null; }
  if (dl) {
    try { await dl.save({ filename: name, data: blob }); return true; }
    catch (e) { if (e && (e.code === 'declined' || e.code === 'rate_limited')) return false; /* 그 밖의 경우는 아래 방법으로 */ }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  return true;
}
const stampName = () => { const d = new Date(), p = n => String(n).padStart(2, '0');   // 예: 20261210_003412
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`; };
function finishSave(msg) {
  state.sent = true;
  $('#sendReady').hidden = true; $('#sendDone').hidden = false;
  $('#doneMsg').innerHTML = msg;
  initAudio(); beep(1318, .12, .1); setTimeout(() => beep(1760, .16, .1), 120);
}
async function saveAsPng() {
  if (!state.finalBlob) return;
  if (await downloadBlob(state.finalBlob, `인생네컷_${stampName()}.png`)) finishSave('PNG 파일로 저장했어요!<br>파일을 선생님께 전해 주세요.');
}
/* 인쇄 장수 입력 창: 고른 장수를 돌려주고, 취소하면 null */
let pdfResolve = null;
function askCopies() {
  return new Promise(res => {
    pdfResolve = res;
    $('#pdfCount').textContent = '1';
    $('#pdfModal').hidden = false;
  });
}
async function saveAsPdf() {
  if (!state.finalBlob) return;
  const n = await askCopies();
  if (!n) return;
  const jpg = await toJpegBlob(state.finalBlob);
  const pdf = await makePdf(jpg, n);
  if (await downloadBlob(pdf, `인생네컷_${stampName()}_${n}장.pdf`)) finishSave(`인쇄용 PDF(${n}장)로 저장했어요!<br>선생님께 파일을 보여 주고 프린트를 부탁해 주세요.`);
}
async function toJpegBlob(blob) {
  const bmp = await createImageBitmap(blob);
  const c = document.createElement('canvas');
  c.width = bmp.width; c.height = bmp.height;
  const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(bmp, 0, 0);
  if (bmp.close) bmp.close();
  const out = await new Promise(r => c.toBlob(r, 'image/jpeg', 0.92));
  c.width = c.height = 0;
  return out;
}
/* A4 한 장짜리 PDF에 사진을 가운데 맞춰 넣기 (외부 라이브러리 없이 직접 만듦) */
async function makePdf(jpegBlob, copies = 1) {
  const bmp = await createImageBitmap(jpegBlob);
  const W = bmp.width, H = bmp.height; if (bmp.close) bmp.close();
  const bytes = new Uint8Array(await jpegBlob.arrayBuffer());
  const PW = 595, PH = 842, M = 24;                       // A4 (pt), 여백 24pt
  const sc = Math.min((PW - 2 * M) / W, (PH - 2 * M) / H);
  const dw = W * sc, dh = H * sc, px = (PW - dw) / 2, py = (PH - dh) / 2;
  const n = Math.max(1, Math.min(10, copies | 0));        // 페이지 수 = 인쇄 장수
  // 객체 번호는 1..total 빈틈 없이: 1 카탈로그, 2 페이지트리, 3 이미지, 이후 페이지/내용 쌍
  const IMG = 3;
  const pageIds = Array.from({ length: n }, (_, i) => 4 + 2 * i);
  const total = 3 + 2 * n;
  const enc = new TextEncoder(), parts = [], offs = [];
  let len = 0;
  const put = d => { parts.push(d); len += d.length; };
  const txt = t => put(enc.encode(t));
  const obj = (k, body) => { offs[k] = len; txt(`${k} 0 obj\n${body}\nendobj\n`); };
  txt('%PDF-1.4\n%\u00e2\u00e3\u00cf\u00d3\n');
  obj(1, '<< /Type /Catalog /Pages 2 0 R >>');
  obj(2, `<< /Type /Pages /Kids [${pageIds.map(id => id + ' 0 R').join(' ')}] /Count ${n} >>`);
  const content = `q ${dw.toFixed(2)} 0 0 ${dh.toFixed(2)} ${px.toFixed(2)} ${py.toFixed(2)} cm /Im0 Do Q`;
  pageIds.forEach(pid => {
    obj(pid, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PW} ${PH}] /Resources << /XObject << /Im0 ${IMG} 0 R >> >> /Contents ${pid + 1} 0 R >>`);
    obj(pid + 1, `<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
  });
  offs[IMG] = len;
  txt(`${IMG} 0 obj\n<< /Type /XObject /Subtype /Image /Width ${W} /Height ${H} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${bytes.length} >>\nstream\n`);
  put(bytes);
  txt('\nendstream\nendobj\n');
  const xref = len;
  let table = `xref\n0 ${total + 1}\n0000000000 65535 f \n`;
  for (let k = 1; k <= total; k++) table += String(offs[k]).padStart(10, '0') + ' 00000 n \n';
  txt(table + `trailer\n<< /Size ${total + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  return new Blob(parts, { type: 'application/pdf' });
}

function showSent() {
  state.sent = true;
  $('#sendReady').hidden = true; $('#sendDone').hidden = false;
  $('#doneMsg').innerHTML = '선생님께 전송이 완료되었습니다!<br>프린트될 때까지 잠시 기다려주세요.';
  initAudio(); beep(1318, .12, .1); setTimeout(() => beep(1760, .16, .1), 120);
}
async function sendToTeacher() {
  if (state.sending || state.sent || !state.finalBlob) return;
  const status = (text, bad) => { $('#sendStatus').textContent = text; $('#sendStatus').classList.toggle('error', !!bad); };
  const code = codeStore.get();
  if (!code) { status('입장 코드 기간이 끝났어요. 처음 화면에서 코드를 다시 입력해 주세요.', true); return; }
  state.sending = true;
  const btn = $('#btnSend'); btn.disabled = true; btn.textContent = '전송 중…'; $('#btnSendBack').disabled = true;
  ['#copyMinus', '#copyPlus'].forEach(s => { $(s).disabled = true; });
  status('사진을 보내고 있어요. 완료 표시가 나올 때까지 화면을 닫지 마세요.'); $('#sendFail').hidden = true;
  $('#sendProgress').hidden = false; $('#sendProgress').classList.add('indeterminate');
  const info = { code: code.code, key: code.key, layout: layout().id, style: state.deco.style, copies: state.copies };
  try {
    if (MODE === 'remote') {
      // 먼저 이 기기 보관함에 넣고 → 보내고 → 서버가 저장을 확인해 주면 보관함에서 지움
      const kept = state.sendUid && await outbox.patch(state.sendUid, info);
      if (!kept) { const r = await outbox.add({ ...info, blob: state.finalBlob }); state.sendUid = r.uid; if (!r.safe) outUnsafe = true; }
      await outbox.send(state.sendUid, n => status(`연결이 불안정해요. 자동으로 다시 보내는 중이에요… (${n}/5)`));
    } else await backend.upload({ ...info, blob: state.finalBlob });
    showSent();
  } catch (err) {
    console.error(err);
    if (err.code === 'BAD_CODE') codeStore.clear();
    const kept = MODE !== 'remote' ? ' 다시 눌러주세요.' : outUnsafe
      ? ' ⚠ 이 브라우저는 사진을 보관할 수 없어요. [이 기기에 사진 저장]을 꼭 눌러 주세요.'
      : err.code === 'BAD_CODE' ? ' 사진은 이 기기에 보관했어요. [처음으로]를 눌러 새 코드를 입력하면 다시 보낼 수 있어요.'
        : ' 사진은 사라지지 않았어요. 이 기기에 보관 중이고, 이 사이트를 열어 두면 자동으로 다시 보내요.';
    status('아직 전송되지 않았어요. ' + errorText(err) + kept, true);
    $('#sendFail').hidden = MODE !== 'remote';
    $('#sendStatus').scrollIntoView({ block: 'center', behavior: 'smooth' });
    btn.disabled = false; btn.innerHTML = '다시 보내기 <span aria-hidden="true">↻</span>'; $('#btnSendBack').disabled = false;
    if (err.code === 'BAD_CODE') { btn.disabled = true; flushOutbox(); }
    renderCopies();
  } finally { state.sending = false; $('#sendProgress').hidden = true; $('#sendProgress').classList.remove('indeterminate'); }
}

/* ---------- 처음으로: 모든 데이터 초기화 ---------- */
function resetAll() {
  shootToken++;                     // 진행 중 촬영이 있다면 중단
  stopCamera(); document.body.classList.remove('capturing');
  destroySet(state.setA); destroySet(state.setB); destroySet(state.confirmed);
  if (state.finalUrl) URL.revokeObjectURL(state.finalUrl);
  Object.assign(state, {
    layoutId: null, origLayoutId: null, setA: null, setB: null, retakeUsed: false, shootingFor: 'A', compareChoice: null,
    confirmed: null, selection: [], adjust: DEFAULT_ADJUST(), deco: DEFAULT_DECO(), fields: DEFAULT_FIELDS(), stickers: [],
    finalBlob: null, finalUrl: null, sending: false, sent: false, sendUid: null
  });
  ['#sendImg', '#doneImg'].forEach(s => $(s).removeAttribute('src'));
  $('#captionInput').value = '';
  $('#pickGrid').innerHTML = ''; $('#reviewGrid').innerHTML = ''; $('#compareGridA').innerHTML = ''; $('#compareGridB').innerHTML = '';
  $('#btnSendBack').disabled = false;
  show('home');
}

/* ---------- 12. 이벤트 연결 ---------- */
function bind() {
  $('#btnStudent').addEventListener('click', () => { initAudio(); phoneSession = false; show(SAVE_ONLY || codeStore.get() ? 'kind' : 'code'); });
  $('#btnStudentPhone').addEventListener('click', () => { initAudio(); phoneSession = true; show('phoneGuide'); });
  $('#phoneUnderstand').addEventListener('change', e => { $('#btnPhoneNext').disabled = !e.target.checked; });
  $('#btnPhoneBack').addEventListener('click', () => show('home'));
  $('#btnPhoneNext').addEventListener('click', () => show(SAVE_ONLY || codeStore.get() ? 'kind' : 'code'));
  $('#btnTeacher').addEventListener('click', () => show('tlogin'));
  $('#btnCodeChange').addEventListener('click', () => { codeStore.clear(); show('code'); });
  $('#codeForm').addEventListener('submit', submitCode);
  $('#codeInput').addEventListener('input', e => { e.target.value = e.target.value.replace(/\D/g, '').slice(0, 4); });
  $('#btnCodeBack').addEventListener('click', () => show(phoneSession ? 'phoneGuide' : 'home'));
  $('#btnLayoutBack').addEventListener('click', () => show('kind'));
  $('#btnKindBack').addEventListener('click', () => show('home'));
  $('#btnKindNext').addEventListener('click', () => show('layout'));
  $('#zoomClose').addEventListener('click', closeZoom);
  $('#zoomModal').addEventListener('click', e => { if (e.target.id === 'zoomModal') closeZoom(); });
  $('#zoomPick').addEventListener('click', () => { if (!zoomId) return; state.layoutId = zoomId; state.origLayoutId = LAYOUTS[zoomId]?.special ? zoomId : null; syncLayoutCards(); closeZoom(); });
  $$('#stepper .step').forEach((el, i) => el.addEventListener('click', () => goBackStep(i + 1)));
  $('#btnLayoutNext').addEventListener('click', () => { state.shootingFor = 'A'; show('shoot'); });

  $('#btnShootStart').addEventListener('click', onShootStart);
  $('#btnSwitchCam').addEventListener('click', async () => { cam.facing = cam.facing === 'user' ? 'environment' : 'user'; try { await startCamera(); } catch (e) { toast('카메라를 바꿀 수 없어요'); } });
  $('#btnCamRetry').addEventListener('click', () => enterShoot());
  $('#btnShootNow').addEventListener('click', () => { if (skipWait) { shootNow = true; skipWait(); } });
  $('#btnRotate').addEventListener('click', () => {
    const on = $('.camera-body').classList.toggle('rot');
    $('#btnRotate').textContent = on ? '📱 화면 방향: 가로 (눕힌 화면)' : '📱 화면 방향: 세로 (기본)';
  });
  $('#btnCamDemo').addEventListener('click', () => { cam.demo = true; stopCamera(); $('#camError').hidden = true; $('#video').classList.remove('mirror'); fitViewfinder(); toast('샘플 사진으로 체험합니다'); });
  window.addEventListener('resize', () => { syncTopbarH(); if (state.screen === 'shoot') fitViewfinder(); if (state.screen === 'pick') syncPick(); });

  $('#btnProceed').addEventListener('click', () => confirmSet('A'));
  $('#btnRetake').addEventListener('click', () => {
    if (state.retakeUsed) return;
    state.retakeUsed = true; state.shootingFor = 'B'; show('shoot');
  });
  $$('.compare-card').forEach(c => c.addEventListener('click', () => { state.compareChoice = c.dataset.set; syncCompare(); }));
  $('#btnCompareConfirm').addEventListener('click', () => state.compareChoice && confirmSet(state.compareChoice));

  $('#btnPickReset').addEventListener('click', () => { state.selection = []; syncPick(); });
  $('#btnPickNext').addEventListener('click', () => show('adjust'));

  $('#tglSoft').addEventListener('click', () => { state.adjust.soft = !state.adjust.soft; syncAdjustUI(); renderAdjust(); });
  $('#tglMono').addEventListener('click', () => { state.adjust.mono = !state.adjust.mono; syncAdjustUI(); renderAdjust(); });
  [['rngBright', 'brightness'], ['rngSat', 'saturation'], ['rngCon', 'contrast']].forEach(([id, k]) => {
    $('#' + id).addEventListener('input', e => { state.adjust[k] = +e.target.value; syncAdjustUI(); renderAdjust(); });
  });
  /* 세 값을 한 번에 맞춤. 채도가 보이도록 흑백은 끄고, 뽀샤시는 그대로 둠 */
  $('#btnWatercolor').addEventListener('click', () => { Object.assign(state.adjust, WATERCOLOR, { mono: false }); syncAdjustUI(); renderAdjust(); });
  $('#btnAdjustReset').addEventListener('click', () => { state.adjust = DEFAULT_ADJUST(); syncAdjustUI(); renderAdjust(); });
  $('#btnAdjustBack').addEventListener('click', () => show('pick'));
  $('#btnAdjustNext').addEventListener('click', () => show(layout().special ? 'frame' : 'decorate'));

  $('#captionInput').addEventListener('input', e => {
    const chars = [...e.target.value]; if (chars.length > 20) e.target.value = chars.slice(0, 20).join('');
    if (e.target.value) leaveSpecialFrame();
    state.deco.text = e.target.value; syncDeco();
  });
  $('#btnDecoBack').addEventListener('click', () => show('adjust'));
  $('#btnDecoRestore').addEventListener('click', () => show('frame'));
  $('#btnDecoNext').addEventListener('click', () => show('sticker'));
  $('#btnFrameKeep').addEventListener('click', () => { restoreSpecialFrame(); show('sticker'); });
  $('#btnFrameDefault').addEventListener('click', () => { if (switchToDefault()) show('decorate'); else toast('기본 프레임이 아직 없어요'); });
  $('#btnFrameBack').addEventListener('click', () => show('adjust'));

  // 스티커
  window.addEventListener('pointermove', onDragMove);
  window.addEventListener('pointerup', onDragEnd);
  window.addEventListener('pointercancel', onDragEnd);
  $('#stkLayer').addEventListener('pointerdown', e => { if (e.target === e.currentTarget && selectedStk) { selectedStk = null; renderStickerLayer(); } });
  $$('#stkTools button').forEach(b => b.addEventListener('click', () => stkTool(b.dataset.act)));
  $('#btnStkClear').addEventListener('click', () => {
    const b = $('#btnStkClear');
    if (b.dataset.armed) { state.stickers = []; selectedStk = null; delete b.dataset.armed; b.textContent = '모두 지우기'; renderStickerLayer(); }
    else { b.dataset.armed = '1'; b.textContent = '정말 모두 지울까요? 한 번 더'; setTimeout(() => { delete b.dataset.armed; b.textContent = '모두 지우기'; }, 3000); }
  });
  window.addEventListener('keydown', e => { if (state.screen === 'sticker' && selectedStk && (e.key === 'Delete' || e.key === 'Backspace') && e.target.tagName !== 'INPUT') { e.preventDefault(); deleteSticker(selectedStk); } });
  $('#btnStkBack').addEventListener('click', () => show(layout().special ? 'frame' : 'decorate'));
  $('#btnStkNext').addEventListener('click', () => { selectedStk = null; show('send'); });

  $('#btnSend').addEventListener('click', sendToTeacher);
  $('#btnSavePng').addEventListener('click', saveAsPng);
  $('#btnSavePdf').addEventListener('click', saveAsPdf);
  $('#pdfMinus').addEventListener('click', () => { const v = Math.max(1, Number($('#pdfCount').textContent) - 1); $('#pdfCount').textContent = v; });
  $('#pdfPlus').addEventListener('click', () => { const v = Math.min(10, Number($('#pdfCount').textContent) + 1); $('#pdfCount').textContent = v; });
  $('#pdfOk').addEventListener('click', () => { $('#pdfModal').hidden = true; if (pdfResolve) { pdfResolve(Number($('#pdfCount').textContent)); pdfResolve = null; } });
  $('#pdfCancel').addEventListener('click', () => { $('#pdfModal').hidden = true; if (pdfResolve) { pdfResolve(null); pdfResolve = null; } });
  if (SAVE_ONLY) {
    $('#btnTeacher').hidden = true;                       // 저장 모드에서는 선생님 모드를 숨김
    $('#btnSend').hidden = true; $('#btnSavePng').hidden = false; $('#btnSavePdf').hidden = false;
    $('.copies-card').hidden = true;                      // 저장 모드에서는 인쇄 장수를 고르지 않음
  }
  $('#copyMinus').addEventListener('click', () => { state.copies -= 1; renderCopies(); });
  $('#copyPlus').addEventListener('click', () => { state.copies += 1; renderCopies(); });
  $('#btnSendBack').addEventListener('click', () => { if (!state.sending && !state.sent) show('sticker'); });
  $('#btnHome').addEventListener('click', resetAll);
  $('#btnSendLater').addEventListener('click', () => { resetAll(); flushOutbox(); });
  $('#btnKeepCopy').addEventListener('click', () => { if (state.finalBlob) downloadBlob(state.finalBlob, `인생네컷_${stampName()}.jpg`); });
  $('#btnOutSend').addEventListener('click', async () => {
    const c = codeStore.get(), n = await outbox.count();
    if (n.dead && c) await outbox.reassign(c.code, c.key);
    toast('사진을 보내고 있어요…'); flushOutbox(true);
  });
  $('#btnOutClear').addEventListener('click', async e => {
    const b = e.currentTarget;
    if (!b.dataset.armed) { b.dataset.armed = '1'; b.textContent = '정말 지울까요?'; setTimeout(() => { delete b.dataset.armed; b.textContent = '코드 끝난 사진 지우기'; }, 3000); return; }
    delete b.dataset.armed; b.textContent = '코드 끝난 사진 지우기'; await outbox.clearDead(); syncOutbox();
  });
  window.addEventListener('online', () => flushOutbox(true));

  window.addEventListener('beforeunload', e => { if (((state.confirmed || state.setA) && !state.sent) || outUnsafe) { e.preventDefault(); e.returnValue = ''; } });
}

bind();
new ResizeObserver(syncTopbarH).observe($('#topbar')); // 상단 바 높이가 바뀌면(단계 표시 등) 고정 사진 위치도 맞추기
initTeacher({ show, toast });
renderHome();
/* 주소로 들어온 값 처리: Google에서 돌아온 경우(state) / 학생 QR(c, k). 처리 후 주소창에서 지움 */
state.fields = DEFAULT_FIELDS();
const inParams = new URLSearchParams(location.search);
if (MODE === 'remote' && inParams.get('state') && (inParams.get('code') || inParams.get('error'))) {
  history.replaceState(null, '', location.pathname);
  googleReturn(inParams);
} else {
  show('home');
  if (MODE === 'remote' && /^\d{4}$/.test(inParams.get('c') || '')) {
    const t = inParams.get('timer');
    history.replaceState(null, '', location.pathname + (t ? '?timer=' + encodeURIComponent(t) : ''));
    enterByQr(inParams.get('c'), inParams.get('k') || '');
  }
}
flushOutbox();
