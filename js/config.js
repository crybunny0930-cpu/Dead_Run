/* =====================================================================
 * Escape from Death: 데드 런 — 밸런스 설정 파일
 * ---------------------------------------------------------------------
 * 게임의 숫자(체력, 속도, 웨이브 구성, 업그레이드)는 모두 여기 있습니다.
 * 코드를 몰라도 이 파일의 숫자만 바꾸면 난이도를 조절할 수 있어요.
 * ===================================================================== */
var EFD = (globalThis.EFD = globalThis.EFD || {});

EFD.CONFIG = {
  TICK_RATE: 60,              // 1초에 게임 규칙을 몇 번 계산할지 (멀티플레이 서버와 같아야 함)
  WORLD_W: 8400,              // 맵 가로 크기 (실제로 다닐 수 있는 땅은 그 안의 다각형: BOUND)
  WORLD_H: 8400,              // 맵 세로 크기

  // ── 도시 (맵 가운데) ───────────────────────────────────
  //  도로가 바둑판처럼 n줄씩 지나가고, 그 사이 구역에 건물이 들어섭니다.
  TOWN: {
    step: 700,                // 도로 사이 최소 간격 (실제로는 700~820 사이에서 제각각)
    n: 9,                     // 가로·세로 도로 수 → 구역 8×8 (바깥쪽 구역은 SHAPE에 따라 일부 빠짐)
    mainW: 170,               // 가운데 큰길 폭
    roadWs: [100, 116, 130, 146], // 나머지 도로 폭 (도로마다 이 중 하나)
    side: 22,                 // 인도 폭
    wall: 14,                 // 벽 두께
    door: 84,                 // 문 폭
    roadWrecks: 55,           // 도로 위 폐차 수
    jitter: 40,               // 교차로를 흔드는 정도 (클수록 도로가 제각각 비스듬함)
    swirl: [0.16, 0.22],      // 도시 바깥쪽이 가운데에 비해 돌아가는 각도 (라디안, 약 9~13도)
    swirlR: 2000,             // 이 거리부터는 다 돌아감
    tilt: 0.05,               // 도시 전체가 기우는 각도 (최대)
    // 도시 윤곽: 방향마다 반지름이 다른 다각형 안의 구역만 지음 (정사각형 도시가 안 되게)
    shapeR: 3300,             // 도시 윤곽의 가장 먼 반지름
    shapeMin: 0.6,            // 가장 가까운 반지름 = shapeR × 이 값
    shapePts: 9,              // 윤곽 꼭짓점 수
  },
  // 맵 경계: 이 다각형 밖은 절벽이라 못 나감
  BOUND: {
    pts: 15,                  // 꼭짓점 수
    min: 0.74,                // 가장 가까운 꼭짓점 반지름 비율 (맵 절반 크기 기준)
    margin: 420,              // 도시 끝에서 절벽까지 최소 거리
  },
  ROCKS: 230,                 // 도시 밖 사막 바위 수

  // ── 집 ───────────────────────────────────────────────
  HOUSE: {
    floorChance: [0.2, 0.5, 0.3], // 단층 / 2층 / 3층 집이 나올 확률
    basementChance: 0.3,          // 지하실이 있을 확률 (주택)
    martBasement: 0.6,            // 마트에 지하 창고가 있을 확률
    shopBasement: 0.45,           // 큰 가게(두 칸)에 지하 창고가 있을 확률
    minRoom: 110,                 // 방 한 변의 최소 길이
  },

  // ── 건물 안 사물 ──────────────────────────────────────
  //  hp: 체력 (0 = 부서지지 않음) / boom: 부서질 때 폭발
  //  box: 보관함 (E로 열어서 안의 아이템을 꺼냄). 값 = 내용물 표(BOX) 이름. 부서지면 내용물이 바닥에 쏟아짐
  OBJECTS: {
    // 주택 - 거실
    sofa:      { name: "소파",       hp: 24 },
    armchair:  { name: "안락의자",   hp: 14 },
    tv:        { name: "TV",         hp: 6 },
    coffee:    { name: "거실 탁자",  hp: 12 },
    bookshelf: { name: "책장",       hp: 28, box: "book" },
    plant:     { name: "화분",       hp: 4 },
    // 주택 - 주방
    fridge:    { name: "냉장고",     hp: 50, box: "fridge" },
    sink:      { name: "조리대",     hp: 0 },
    stove:     { name: "가스레인지", hp: 0 },
    cupboard:  { name: "찬장",       hp: 16, box: "kitchen" },
    gas:       { name: "가스통",     hp: 6, boom: true },
    table:     { name: "식탁",       hp: 16 },
    chair:     { name: "의자",       hp: 5 },
    // 주택 - 침실 / 욕실
    bed:       { name: "침대",       hp: 30 },
    wardrobe:  { name: "옷장",       hp: 30, box: "clothes" },
    desk:      { name: "책상",       hp: 16, box: "desk" },
    nightstand:{ name: "협탁",       hp: 8, box: "desk" },
    bathtub:   { name: "욕조",       hp: 0 },
    toilet:    { name: "변기",       hp: 0 },
    basin:     { name: "세면대",     hp: 0 },
    // 가게
    shelf:     { name: "진열대",     hp: 40, box: "shop" },
    counter:   { name: "계산대",     hp: 0, box: "shop" },
    crate:     { name: "나무 상자",  hp: 12, box: "crate" },
    barrel:    { name: "드럼통",     hp: 10, boom: true },
    cart:      { name: "카트",       hp: 10 },
    rack:      { name: "옷걸이",     hp: 10 },
    washer:    { name: "세탁기",     hp: 0 },
    pc:        { name: "컴퓨터 책상", hp: 14 },
    workbench: { name: "작업대",     hp: 0 },   // 근처에서 고급 제작 가능
    barricade: { name: "바리케이드", hp: 45 },  // 제작해서 설치 (좀비가 두드려 부숨)
    pbench:    { name: "작업대",     hp: 30 },  // 직접 설치한 작업대
    gunrack:   { name: "총기 진열장", hp: 20, box: "gun" },
    oven:      { name: "오븐",       hp: 0 },
    machine:   { name: "커피 머신",  hp: 10 },
    mirror:    { name: "거울 선반",  hp: 8 },
    gym:       { name: "운동기구",   hp: 0 },
    trash:     { name: "쓰레기통",   hp: 8, box: "trash" },
    bench:     { name: "벤치",       hp: 12 },
    door:      { name: "문",         hp: 30 },  // E키로 열고 닫음. 닫힌 문은 좀비가 두드려 부숨 (총으로도 부서짐)
    pump:      { name: "주유기",     hp: 0 },
    // 구조물
    wall:      { name: "벽",         hp: 0 },
    rail:      { name: "난간",       hp: 0 },
    ruin:      { name: "무너진 벽",  hp: 0 },
  },
  // 가스통·드럼통 폭발
  OBJ_BLAST: { r: 105, dmgPlayer: 2, dmgEnemy: 40 },
  MAX_ENEMIES: 260,           // 동시에 존재할 수 있는 최대 좀비 수
  SPAWN_DIST_MIN: 820,        // 좀비가 플레이어로부터 이만큼 떨어진 곳에서 등장
  SPAWN_DIST_MAX: 980,

  // ── 플레이어 기본 능력치 ──────────────────────────────
  PLAYER: {
    radius: 14,
    maxHp: 3,                 // 하드코어: 기본 체력 3칸
    iframe: 0.9,              // 맞은 뒤 무적 시간(초)
    moveSpeed: 210,
    dashSpeed: 720,
    dashTime: 0.16,
    dashCd: 2.2,              // 대시 재사용 대기시간(초)
    bag: 8,                   // 기본 가방 칸 수 (가방 장비를 메면 늘어남)
  },

  // ── 아이템 ─────────────────────────────────────────────
  //  t: 종류 (gun 총·활 / melee 근접 / throw 던지기 / food 음식 / med 의약품 / ammo 탄약)
  //  cls: 사거리 (far 원거리 / mid 중거리 / near 근거리)
  //  dur: 내구도 (총은 쏠 때마다, 근접 무기는 휘두를 때마다 1씩 닳음. 0이 되면 부서짐)
  //  총: ammo 쓰는 탄약 / mag 탄창 / rate 초당 발사 / reload 재장전(초) / speed 탄속 / range 사거리 / spread 퍼짐 / pellets 한 번에 나가는 탄 수
  //  noise: 소음 지수 (0 조용함 ~ 1 아주 시끄러움). 클수록 멀리 있는 좀비까지 몰려옴 (근접 무기는 0.12)
  //  근접: reach 닿는 거리 / arc 휘두르는 각도(라디안) / rate 초당 휘두르기 / kb 밀쳐내기
  //  음식: food 배고픔 회복 / water 목마름 회복 / hp 체력 회복
  //  max: 한 칸에 겹쳐 담을 수 있는 수
  ITEMS: {
    pistol:   { name: "권총",       icon: "🔫", t: "gun", noise: 0.55, cls: "far", ammo: "a9",  dmg: 3,   rate: 4.5, mag: 12, reload: 1.1, speed: 900,  range: 620, spread: 0.05, pellets: 1, kb: 110, dur: 220, w: 9 },
    smg:      { name: "기관단총",   icon: "🔫", t: "gun", noise: 0.7, cls: "far", ammo: "a9",  dmg: 2.2, rate: 11,  mag: 30, reload: 1.6, speed: 950,  range: 560, spread: 0.11, pellets: 1, kb: 70,  dur: 400, w: 4 },
    shotgun:  { name: "산탄총",     icon: "🔫", t: "gun", noise: 0.95, cls: "far", ammo: "a12", dmg: 2.2, rate: 1.3, mag: 6,  reload: 2.0, speed: 820,  range: 420, spread: 0.07, pellets: 6, kb: 220, dur: 120, w: 4 },
    rifle:    { name: "소총",       icon: "🔫", t: "gun", noise: 1, cls: "far", ammo: "a76", dmg: 9,   rate: 1.6, mag: 5,  reload: 1.8, speed: 1400, range: 900, spread: 0.01, pellets: 1, kb: 200, dur: 150, w: 3, pierce: 2 },
    bow:      { name: "활",         icon: "🏹", t: "gun", noise: 0.08, cls: "mid", ammo: "arrow", dmg: 7, rate: 1.4, mag: 1, reload: 0.45, speed: 760, range: 520, spread: 0.02, pellets: 1, kb: 160, dur: 160, w: 4, pierce: 1, silent: true },
    spear:    { name: "창",         icon: "🔱", t: "melee", cls: "mid", dmg: 6,  reach: 92, arc: 0.55, rate: 1.6, kb: 240, dur: 90,  w: 4 },
    pipe:     { name: "쇠파이프",   icon: "🪛", t: "melee", cls: "mid", dmg: 5,  reach: 74, arc: 1.3,  rate: 1.7, kb: 300, dur: 110, w: 5 },
    bat:      { name: "야구 방망이", icon: "🏏", t: "melee", cls: "near", dmg: 5, reach: 58, arc: 1.6,  rate: 2.0, kb: 320, dur: 80,  w: 6 },
    knife:    { name: "칼",         icon: "🔪", t: "melee", cls: "near", dmg: 4, reach: 44, arc: 1.1,  rate: 3.4, kb: 90,  dur: 140, w: 7 },
    axe:      { name: "도끼",       icon: "🪓", t: "melee", cls: "near", dmg: 9, reach: 56, arc: 1.4,  rate: 1.3, kb: 260, dur: 70,  w: 4 },
    fist:     { name: "맨주먹",     icon: "✊", t: "melee", cls: "near", dmg: 1.5, reach: 38, arc: 1.2, rate: 2.6, kb: 150, w: 0 }, // 빈 칸일 때 (줍거나 떨어지지 않음)
    grenade:  { name: "수류탄",     icon: "💣", t: "throw", cls: "mid", noise: 1.3, dmg: 40, blast: 120, throwDist: 420, fuse: 1.1, max: 4, w: 4 },
    molotov:  { name: "화염병",     icon: "🍾", t: "throw", cls: "mid", noise: 0.5, dmg: 22, blast: 95,  throwDist: 380, fuse: 0,   max: 4, w: 3 },
    a9:       { name: "9mm 탄",     icon: "🟡", t: "ammo", max: 90, pack: [10, 24], w: 12 },
    a12:      { name: "산탄",       icon: "🔴", t: "ammo", max: 40, pack: [4, 10],  w: 7 },
    a76:      { name: "소총탄",     icon: "🟠", t: "ammo", max: 40, pack: [4, 10],  w: 6 },
    arrow:    { name: "화살",       icon: "➶",  t: "ammo", max: 30, pack: [4, 9],   w: 5 },
    can:      { name: "통조림",     icon: "🥫", t: "food", food: 45, water: 0,  max: 5, w: 8 },
    bread:    { name: "빵",         icon: "🍞", t: "food", food: 30, water: -5, max: 5, w: 8 },
    choco:    { name: "초코바",     icon: "🍫", t: "food", food: 18, water: 0,  max: 8, w: 9 },
    water:    { name: "생수",       icon: "💧", t: "food", food: 0,  water: 50, max: 5, w: 10 },
    soda:     { name: "탄산음료",   icon: "🥤", t: "food", food: 6,  water: 32, max: 5, w: 8 },
    bandage:  { name: "붕대",       icon: "🩹", t: "med", hp: 1, max: 6, w: 7 },
    medkit:   { name: "구급상자",   icon: "💊", t: "med", hp: 3, max: 3, w: 2 },
    // 재료 (제작에 씀)
    metal:    { name: "고철 조각",  icon: "🔩", t: "mat", max: 20, pack: [1, 3], w: 8 },
    wood:     { name: "나무판",     icon: "🪵", t: "mat", max: 20, pack: [1, 3], w: 8 },
    cloth:    { name: "천 조각",    icon: "🧶", t: "mat", max: 20, pack: [1, 3], w: 8 },
    parts:    { name: "부품",       icon: "🔧", t: "mat", max: 20, pack: [1, 2], w: 5 },
    // 장비 (slot: head 머리 / body 몸 / arms 팔 / legs 다리 / acc 보조)
    //  def: 맞았을 때 막아낼 확률 (합쳐서 최대 65%) / dur: 막을 수 있는 횟수
    cap:      { name: "야구 모자",  icon: "🧢", t: "wear", slot: "head", def: 0.05, dur: 5,  w: 5 },
    helmet:   { name: "군용 헬멧",  icon: "🪖", t: "wear", slot: "head", def: 0.18, dur: 12, w: 2 },
    jacket:   { name: "가죽 재킷",  icon: "🧥", t: "wear", slot: "body", def: 0.12, dur: 10, w: 4 },
    vest:     { name: "방탄 조끼",  icon: "🦺", t: "wear", slot: "body", def: 0.25, dur: 18, w: 1.5 },
    gloves:   { name: "전술 장갑",  icon: "🧤", t: "wear", slot: "arms", def: 0.05, dur: 10, reload: 0.8, melee: 1.15, w: 3 },
    guard:    { name: "천 팔보호대", icon: "🦾", t: "wear", slot: "arms", def: 0.08, dur: 6, w: 2 },
    pants:    { name: "군용 바지",  icon: "👖", t: "wear", slot: "legs", def: 0.1,  dur: 10, w: 3 },
    shoes:    { name: "러닝화",     icon: "👟", t: "wear", slot: "legs", speed: 1.12, w: 3 },
    pack_s:   { name: "작은 가방",  icon: "🎒", t: "wear", slot: "acc", bag: 4, w: 3 },
    pack_l:   { name: "등산 배낭",  icon: "🧳", t: "wear", slot: "acc", bag: 8, w: 1 },
    torch:    { name: "손전등",     icon: "🔦", t: "wear", slot: "acc", light: 1, w: 3 },
    // 설치물 (하단 바에 들고 클릭하면 앞에 설치)
    barricade:{ name: "나무 바리케이드", icon: "🚧", t: "build", max: 3, w: 0 },
    pbench:   { name: "작업대 키트", icon: "🛠️", t: "build", max: 1, w: 0 },
    spikes:   { name: "가시 덫",    icon: "📌", t: "build", max: 5, w: 0 },
    // 무기 개조 부품 (작업대에서 청사진으로 제작 → 가방에서 무기를 고르고 "개조"로 장착. 무기마다 2칸)
    //  for: gun 총·활 / melee 근접 / any 둘 다
    m_mag:    { name: "확장 탄창",  icon: "📦", t: "mod", for: "gun",   desc: "탄창 +50%",                      fx: { mag: 1.5 } },
    m_scope:  { name: "조준경",     icon: "🔭", t: "mod", for: "gun",   desc: "퍼짐 -50%, 사거리 +25%, 치명타 +10%", fx: { spread: 0.5, range: 1.25, crit: 0.1 } },
    m_barrel: { name: "강화 총열",  icon: "💥", t: "mod", for: "gun",   desc: "피해 +25%",                      fx: { dmg: 1.25 } },
    m_trigger:{ name: "속사 방아쇠", icon: "🔥", t: "mod", for: "gun",  desc: "연사 속도 +25%",                 fx: { rate: 1.25 } },
    m_pierce: { name: "철갑탄 키트", icon: "🗡️", t: "mod", for: "gun",  desc: "관통 +1",                        fx: { pierce: 1 } },
    m_fire:   { name: "소이 개조",  icon: "☄️", t: "mod", for: "gun",   desc: "명중 시 작은 폭발",               fx: { exp: 40 } },
    m_blade:  { name: "날 강화",    icon: "⚔️", t: "mod", for: "melee", desc: "근접 피해 +35%",                 fx: { dmg: 1.35 } },
    m_grip:   { name: "강화 손잡이", icon: "🛡️", t: "mod", for: "any",  desc: "넉백 +50%, 내구도 닳는 속도 절반", fx: { kb: 1.5, wear: 0.5 } },
  },
  MOD_SLOTS: 2,               // 무기 하나에 다는 개조 부품 수
  START_GUNS: ["pistol", "pistol", "smg", "shotgun", "rifle", "bow"], // 시작 원거리 무기 (무작위)
  INV_SIZE: 18,               // 가방 칸 최대 수 (기본 PLAYER.bag칸 + 가방 장비)
  // ── 제작 ──────────────────────────────────────────────
  //  need: 재료 / n: 만들어지는 개수 / bench: 작업대 근처에서만 / bp: 청사진을 찾아야 만들 수 있음
  RECIPES: [
    { out: "bandage",   n: 1, need: { cloth: 2 } },
    { out: "guard",     n: 1, need: { cloth: 3 } },
    { out: "arrow",     n: 8, need: { wood: 1, metal: 1 } },
    { out: "barricade", n: 1, need: { wood: 4, metal: 1 } },
    { out: "spikes",    n: 2, need: { metal: 3, wood: 1 } },
    { out: "pbench",    n: 1, need: { wood: 5, metal: 3, parts: 1 } },
    { out: "spear",     n: 1, need: { wood: 2, metal: 1 }, bench: true },
    { out: "molotov",   n: 1, need: { cloth: 1, soda: 1 }, bench: true },
    { out: "a9",        n: 12, need: { metal: 2, parts: 1 }, bench: true },
    { out: "a12",       n: 5, need: { metal: 2, parts: 1 }, bench: true },
    { out: "grenade",   n: 1, need: { metal: 2, parts: 2 }, bench: true },
    { out: "m_mag",     n: 1, need: { metal: 3, parts: 2 }, bench: true, bp: true },
    { out: "m_scope",   n: 1, need: { metal: 1, parts: 3 }, bench: true, bp: true },
    { out: "m_barrel",  n: 1, need: { metal: 4, parts: 1 }, bench: true, bp: true },
    { out: "m_trigger", n: 1, need: { metal: 2, parts: 2 }, bench: true, bp: true },
    { out: "m_pierce",  n: 1, need: { metal: 4, parts: 2 }, bench: true, bp: true },
    { out: "m_fire",    n: 1, need: { metal: 2, parts: 3, cloth: 1 }, bench: true, bp: true },
    { out: "m_blade",   n: 1, need: { metal: 3, wood: 1 }, bench: true, bp: true },
    { out: "m_grip",    n: 1, need: { wood: 2, cloth: 2, metal: 1 }, bench: true, bp: true },
  ],
  BENCH_DIST: 110,            // 작업대에서 이 거리 안이면 작업대 제작 가능
  TRAP: { r: 22, dmg: 4, uses: 20, slow: 0.4 }, // 가시 덫: 밟은 좀비에게 피해·감속, uses번 쓰면 사라짐
  BP_CHANCE: 0.06,            // 보관함 하나에 청사진이 들어 있을 확률 (책상·책장·총포사는 2배)

  // 보관함 종류별 내용물 (숫자 = 비중). "building"은 그 건물 종류(LOOT)를 따름
  BOX: {
    fridge:  { n: [1, 4], t: { can: 2, water: 4, soda: 3, bread: 2, choco: 1 } },
    kitchen: { n: [0, 3], t: { can: 4, bread: 2, choco: 2, cloth: 1, knife: 1 } },
    clothes: { n: [0, 3], t: { cloth: 4, cap: 2, jacket: 1.5, pants: 1.2, shoes: 1.2, pack_s: 1, gloves: 0.5, pack_l: 0.25 } },
    desk:    { n: [0, 3], t: { parts: 2, bandage: 2, torch: 1, choco: 1, a9: 1, cloth: 1 } },
    book:    { n: [0, 2], t: { choco: 1, cloth: 1, parts: 1 } },
    shop:    { n: [0, 3], t: "building" },
    crate:   { n: [1, 3], t: { wood: 3, metal: 3, parts: 1.5, cloth: 1, "*": 3 } },
    gun:     { n: [2, 4], t: { pistol: 1.5, smg: 1, shotgun: 1, rifle: 1, bow: 0.8, a9: 4, a12: 3, a76: 3, arrow: 2, grenade: 1.5, helmet: 1, vest: 0.8 } },
    trash:   { n: [0, 2], t: { metal: 2, cloth: 2, parts: 1, wood: 1 } },
  },
  // 건물 종류별로 나오는 아이템 (숫자 = 나올 확률 비중)
  LOOT: {
    house:    { cloth: 1, wood: 1, cap: 0.4, jacket: 0.3, can: 3, bread: 2, choco: 2, water: 3, soda: 2, bandage: 2, medkit: 0.4, knife: 1, bat: 0.8, a9: 1.2, a12: 0.5, pipe: 0.5 },
    mart:     { can: 4, bread: 3, choco: 3, water: 4, soda: 3, bandage: 1, knife: 0.6, bat: 0.4, molotov: 0.4 },
    gun:      { pistol: 1.5, smg: 1, shotgun: 1, rifle: 1, bow: 0.8, a9: 4, a12: 3, a76: 3, arrow: 2, grenade: 1.5 },
    hardware: { metal: 3, wood: 3, parts: 2, gloves: 0.8, axe: 1.5, pipe: 1.5, bat: 1, knife: 1, spear: 1, molotov: 1, arrow: 0.6 },
    store:    { parts: 1, torch: 0.6, pack_s: 0.4, bandage: 2, medkit: 0.6, choco: 2, water: 2, soda: 1.5, knife: 0.5 },
    food:     { can: 3, bread: 3, water: 3, soda: 2, knife: 1 },
    gas:      { water: 3, soda: 3, choco: 3, molotov: 2, pipe: 1 },
    other:    { cloth: 1, metal: 1, parts: 0.6, can: 1.5, water: 1.5, choco: 1.5, bandage: 1, bat: 0.5, pipe: 0.5, a9: 0.7, grenade: 0.2 },
  },
  // 배고픔·목마름 (100 = 배부름). 0이 되면 starveHurt초마다 체력 1씩 잃음
  STATUS: { hungerTime: 420, thirstTime: 300, starveHurt: 25 },
  ZOMBIE_DROP: 0.08,          // 좀비가 쓰러지며 아이템(탄약·재료·음식)을 떨어뜨릴 확률

  // ── 기본 무기 ─────────────────────────────────────────
  WEAPON: {
    dmg: 3,
    fireRate: 5,              // 초당 발사 수
    magSize: 14,
    reloadTime: 1.25,
    bulletSpeed: 900,
    range: 620,
    multishot: 1,
    spread: 0.05,             // 기본 탄 퍼짐(라디안)
    pierce: 0,
    crit: 0.05,               // 치명타 확률
    knockback: 120,
    explosive: 0,             // 폭발탄 반경 (0이면 없음)
  },

  // ── 좀비 종류 ─────────────────────────────────────────
  //  hp: 체력 / speed: 이동속도 / r: 크기 / dmg: 플레이어에게 주는 피해
  //  xp: 떨어뜨리는 경험치 / scrap: 주는 고철(영구 성장 재화) / kbRes: 넉백 저항(0~1)
  ENEMIES: {
    walker:  { name: "배회자",     hp: 5,   speed: 82,  r: 14, dmg: 1, xp: 1,  scrap: 1,  kbRes: 0,    color: "#7d8f5a" },
    runner:  { name: "질주자",     hp: 3,   speed: 165, r: 11, dmg: 1, xp: 1,  scrap: 1,  kbRes: 0,    color: "#b8a04a" },
    brute:   { name: "거대 좀비",  hp: 46,  speed: 58,  r: 27, dmg: 2, xp: 6,  scrap: 4,  kbRes: 0.85, color: "#6b4a3a" },
    bomber:  { name: "폭탄 좀비",  hp: 6,   speed: 105, r: 15, dmg: 2, xp: 2,  scrap: 2,  kbRes: 0,    color: "#c0602f",
               fuse: 0.55, triggerDist: 48, blastR: 95, blastDmgEnemy: 30 },
    spitter: { name: "산성 좀비",  hp: 8,   speed: 70,  r: 15, dmg: 1, xp: 2,  scrap: 2,  kbRes: 0.2,  color: "#5aa86b",
               keepDist: 280, shootCd: 2.3, projSpeed: 250, projR: 8 },
    alpha:   { name: "알파 좀비",  hp: 900, speed: 92,  r: 42, dmg: 2, xp: 40, scrap: 60, kbRes: 0.97, color: "#8a1f1f",
               chargeCd: 5, chargeSpeed: 520, chargeTime: 0.7, boss: true },
  },

  // ── 웨이브 구성 ───────────────────────────────────────
  //  duration: 웨이브 길이(초) / rate: 초당 등장 수 / mix: 종류별 등장 비율
  WAVES: [
    { duration: 30, rate: 1.0, mix: { walker: 1 } },
    { duration: 32, rate: 1.4, mix: { walker: 4, runner: 1 } },
    { duration: 34, rate: 1.8, mix: { walker: 3, runner: 2 } },
    { duration: 34, rate: 2.0, mix: { walker: 3, runner: 2, bomber: 1 } },
    { duration: 36, rate: 2.2, mix: { walker: 3, runner: 2, bomber: 1, brute: 0.4 } },
    { duration: 36, rate: 2.5, mix: { walker: 3, runner: 2, bomber: 1, spitter: 1, brute: 0.5 } },
    { duration: 38, rate: 2.8, mix: { walker: 2, runner: 3, bomber: 1.2, spitter: 1, brute: 0.6 } },
    { duration: 38, rate: 3.2, mix: { walker: 2, runner: 3, bomber: 1.5, spitter: 1.3, brute: 0.8 } },
    { duration: 40, rate: 3.6, mix: { walker: 2, runner: 3, bomber: 1.6, spitter: 1.5, brute: 1 } },
    { duration: 42, rate: 4.2, mix: { walker: 2, runner: 3.5, bomber: 2, spitter: 1.6, brute: 1.2 } },
  ],
  // ── 웨이브 주기 ──────────────────────────────────────
  //  웨이브는 정해진 주기로만 옴. 그 사이(고요한 시간)엔 필드에 좀비 몇 마리만 방황함
  CALM: {
    first: 120,               // 게임 시작 후 첫 웨이브까지(초) — 이 동안 파밍
    between: 80,              // 웨이브가 끝나고 다음 웨이브까지(초)
    warn: 15,                 // 웨이브 몇 초 전에 경고할지
    roam: 26,                 // 플레이어 주변 필드를 방황하는 좀비 수 (웨이브마다 +roamPerWave)
    roamPerWave: 3,
    roamRate: 0.5,            // 모자라면 초당 몇 마리씩 채울지
    roamMix: { walker: 7, runner: 1.5, bomber: 0.5, spitter: 0.5 },
    roamMinDist: 900,         // 플레이어에게서 roamMinDist~roamMaxDist 떨어진 곳에 생김 (눈앞에 갑자기 생기지 않게)
    roamMaxDist: 2200,
    roamFar: 3200,            // 이보다 멀어진 방황 좀비는 사라짐 (다시 플레이어 근처에 채워짐)
  },
  // ── 어그로 (좀비가 나를 알아채는 것) ─────────────────────
  //  방황하는 좀비는 나를 보거나(sight) 소리를 들으면 쫓아옴.
  //  무기의 noise(소음 지수)가 클수록 소리가 멀리 퍼지고(radius × noise), 알아챌 확률도 높음
  AGGRO: {
    sight: 300,               // 이 거리 안에서 나를 보면 바로 쫓아옴 (건물 안팎이 다르면 절반)
    radius: 1100,             // 소음 지수 1일 때 소리가 퍼지는 거리
    chance: 1.4,              // 알아챌 확률 = noise × (1 - 거리/퍼지는 거리) × chance
    forget: 20,               // 나를 놓치고 이 시간(초)이 지나면 다시 방황
    wander: 0.38,             // 방황할 때 속도 (원래 속도에 곱함)
  },
  // 웨이브가 지날수록 좀비 체력이 늘어남 (웨이브당 +%)
  HP_SCALE_PER_WAVE: 0.12,

  // ── 탈출 단계 (마지막 웨이브 이후) ─────────────────────
  ESCAPE: {
    rate: 3.8,                // 탈출 중 좀비 등장 속도
    mix: { walker: 2, runner: 4, bomber: 2, spitter: 1.5, brute: 1 },
    zoneR: 110,               // 탈출 지점 크기
    holdTime: 15,             // 탈출 지점 안에서 버텨야 하는 시간(초)
    zoneDist: 1300,           // 플레이어로부터 탈출 지점까지 거리
  },

  // ── 영구 성장 (판이 끝나도 유지, 고철로 구매) ───────────
  META: [
    { id: "m_hp",     name: "단련된 몸",   desc: "시작 최대 체력 +1",     max: 2, cost: [120, 400] },
    { id: "m_dmg",    name: "사격 훈련",   desc: "피해량 +8%",            max: 5, cost: [40, 80, 140, 220, 320] },
    { id: "m_reload", name: "장전 숙련",   desc: "재장전 시간 -7%",       max: 4, cost: [40, 90, 160, 250] },
    { id: "m_speed",  name: "체력 단련",   desc: "이동 속도 +5%",         max: 4, cost: [50, 100, 170, 260] },
    { id: "m_magnet", name: "넓은 주머니", desc: "가방 +1칸",             max: 2, cost: [40, 120] },
    { id: "m_start",  name: "생존 키트",   desc: "붕대·통조림·생수를 들고 시작", max: 1, cost: [150] },
  ],
};

// 청사진: 개조 부품마다 하나씩 (주우면 그 부품을 만들 수 있게 됨)
for (const k in EFD.CONFIG.ITEMS) {
  const d = EFD.CONFIG.ITEMS[k];
  if (d.t === "mod") EFD.CONFIG.ITEMS["bp_" + k] = { name: "청사진: " + d.name, icon: "📜", t: "bp", mod: k, w: 0 };
}
