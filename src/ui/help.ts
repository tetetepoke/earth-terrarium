import { escapeHtml } from './format';

/**
 * 「？」ボタンの説明。
 * simple / effect：小学生にも分かる言葉（いつも表示）
 * term / unit / formula / note：専門設定のときだけ表示する正式な科学用語・単位・式
 * status：'ready' = このバージョンの計算に使う、'later' = まだ計算に使っていない（じゅんび中）
 */
export interface HelpEntry {
  icon: string;
  title: string;
  simple: string;
  effect: string;
  term?: string;
  unit?: string;
  formula?: string;
  note?: string;
  status?: 'ready' | 'later';
  phase?: string;
}

export const HELP: Record<string, HelpEntry> = {
  // ---- 天体 ----
  size: { icon: '🌍', title: '惑星の大きさ', simple: '惑星の大きさです。重さもいっしょに変わります（中身のつまり具合は同じまま）。', effect: '大きくすると重力が強くなり、空気が地面を押す力（気圧）も強くなります。', term: '惑星半径 R・惑星質量 M', unit: 'm, kg', formula: 'M = ρ · 4/3 πR³（かんたん設定では密度 ρ を保つ）\ng = GM / R²', status: 'ready' },
  planetMass: { icon: '⚖️', title: '惑星の重さ', simple: '惑星の重さです。', effect: '重いほど重力が強くなり、ものが強く引っぱられます。', term: '惑星質量 M', unit: 'kg', formula: 'g = GM / R²　ρ = M / (4/3 πR³)', status: 'ready' },
  planetRadius: { icon: '📐', title: '惑星の半径', simple: '惑星の中心から地面までの長さです。', effect: '同じ重さで大きくすると、重力は弱くなります。', term: '平均半径 R', unit: 'm', formula: 'g = GM / R²', status: 'ready' },
  sun: { icon: '☀️', title: '太陽の明るさ', simple: '太陽がどれくらい明るく光っているかです。生まれたばかりの太陽は今より暗かったと考えられています。', effect: '明るいほど、惑星が受け取る光（あたたかさのもと）が増えます。', term: '恒星光度 L', unit: 'W（現在の太陽 = 3.828×10²⁶ W）', formula: '日射量 S = L / (4π a² √(1−e²))', status: 'ready' },
  starMass: { icon: '⭐', title: '太陽の重さ', simple: '太陽の重さです。', effect: '重いほど、惑星が太陽のまわりを回る速さが速くなり、1年が短くなります。', term: '恒星質量 M☉', unit: 'kg', formula: '公転周期 T = 2π √(a³ / G(M☉ + M))', status: 'ready' },
  distance: { icon: '📏', title: '太陽までの距離', simple: '太陽からどれくらい離れているかです。1 は今の地球と同じ距離です。', effect: '遠いほど光が弱くなり、1年が長くなります。距離が2倍なら光は4分の1。', term: '軌道長半径 a', unit: 'AU（1 AU = 1.496×10¹¹ m）', formula: 'S ∝ L / a²　T ∝ √a³', status: 'ready' },
  eccentricity: { icon: '🥚', title: '軌道のゆがみ', simple: '太陽のまわりを回る道が、まんまるか、たまご形かです。', effect: 'たまご形ほど、太陽に近い時期と遠い時期の差が大きくなります。', term: '軌道離心率 e', unit: '0〜1', formula: '近日点の日射 L/(4π(a(1−e))²)', status: 'ready' },
  day: { icon: '🌀', title: '1日の長さ', simple: '惑星が1回まわる（自転する）のにかかる時間です。', effect: '昼と夜の長さが変わります。昼夜のくり返しは次の段階で動き出します。', term: '自転周期（恒星日）', unit: 's', formula: '太陽日 = 1 / (1/P自転 − 1/T公転)', status: 'ready' },
  tilt: { icon: '🧭', title: '地軸のかたむき', simple: '惑星がどれくらいかたむいて回っているかです。季節のもとになります。', effect: 'かたむきが大きいほど、夏と冬の差が大きくなります。0 にすると季節がなくなります。', term: '赤道傾斜角 ε', unit: '度', formula: '太陽の赤緯 δ = asin(sin ε · sin λ)（λ：太陽黄経）', status: 'ready' },
  moonMass: { icon: '🌙', title: '月の重さ', simple: '月の重さです。0 にすると月のない惑星になります。', effect: '重いほど、海を引っぱる力（潮の満ち引き）が強くなります。', term: '衛星質量 m', unit: 'kg', formula: '起潮力 ∝ m / d³', note: '潮の満ち引きの計算は Phase 1-6 で始まります。', status: 'ready' },
  moonDistance: { icon: '🔭', title: '月までの距離', simple: '惑星から月までの距離です。生まれたばかりの月はずっと近くにあったと考えられています。', effect: '近いほど潮の力が強くなります（距離が半分なら8倍）。', term: '衛星の軌道長半径 d', unit: 'm', formula: '公転周期 2π √(d³ / G(M + m))', status: 'ready' },
  // ---- 内部 ----
  coreMassFraction: { icon: '🟠', title: '中心の金属の芯の割合', simple: '惑星の中心にある、鉄でできた芯（核）の重さの割合です。', effect: '大きいほど芯が大きくなります。磁場などの計算に使う予定です。', term: '核の質量分率', unit: '−', formula: '核半径 ≈ (3·f·M / 4π·11000)^⅓', status: 'ready' },
  continentalCrustThickness: { icon: '🏔️', title: '陸の地面の厚さ', simple: '陸をつくる岩の層（大陸地殻）の厚さです。', effect: '厚いほど、海に対して陸が高くうき上がります。', term: '大陸地殻の厚さ h_c', unit: 'm', formula: 'アイソスタシー：e = h (1 − ρ地殻 / ρマントル)', status: 'ready' },
  oceanicCrustThickness: { icon: '🌊', title: '海の底の地面の厚さ', simple: '海の底をつくる岩の層（海洋地殻）の厚さです。', effect: '厚いほど海の底が浅くなります。', term: '海洋地殻の厚さ h_o', unit: 'm', formula: 'e = h (1 − ρ地殻 / ρマントル)', status: 'ready' },
  continentalCrustDensity: { icon: '🪨', title: '陸の岩の重さ', simple: '陸の岩（花こう岩のなかま）1立方メートルあたりの重さです。', effect: '軽いほど、陸が高くうき上がります。', term: '大陸地殻の密度 ρ_c', unit: 'kg/m³', formula: 'e = h (1 − ρ_c / ρ_m)', status: 'ready' },
  oceanicCrustDensity: { icon: '⚫', title: '海の底の岩の重さ', simple: '海の底の岩（玄武岩のなかま）1立方メートルあたりの重さです。', effect: '重いほど海の底が深くしずみます。', term: '海洋地殻の密度 ρ_o', unit: 'kg/m³', formula: 'e = h (1 − ρ_o / ρ_m)', status: 'ready' },
  mantleDensity: { icon: '🟤', title: '地面の下の岩の重さ', simple: '地面のずっと下にある岩（マントル）の重さです。地面はこの上にうかんでいます。', effect: '重いほど、上の地面がよくうきます。', term: '上部マントルの密度 ρ_m', unit: 'kg/m³', formula: 'e = h (1 − ρ地殻 / ρ_m)', status: 'ready' },
  land: { icon: '🏝️', title: '陸のもとの広さ', simple: '陸をつくる軽い岩（大陸地殻）が、惑星のどれくらいをおおっているかです。', effect: '広いほど陸地が増えます。ただし水が多いと、陸のもとがあっても海にしずみます。', term: '大陸地殻の面積分率', unit: '%', formula: '大陸らしさ k = smoothstep(θ−w, θ+w, n(p))\nθ は面積分率が指定値になるよう二分法で決める', note: '陸の位置と形はシードから決まる仮定です（観測で決められないため）。', status: 'ready' },
  crustThicknessVariation: { icon: '〰️', title: '地面の厚さのムラ', simple: '地面の厚さが場所によってどれくらいちがうかです。', effect: 'ムラが大きいほど、高い所と低い所の差が大きくなります。', term: '地殻厚さの相対変動', unit: '−', formula: 'h = h_o(1+0.3vt) + (h_c(1+1.6vt) − h_o(1+0.3vt))·k', status: 'ready' },
  internalHeatFlow: { icon: '♨️', title: '中から出てくる熱', simple: '惑星の内側から地面へ出てくる熱の量です。生まれたばかりの惑星では、とても多くなります。', effect: '多いほど地面があたたまります（今の地球ではとても小さい）。火山や地震への影響は次の段階で計算します。', term: '内部熱流量', unit: 'W', formula: '地表への熱流束 = 内部熱流量 / 4πR²（一様）', status: 'ready' },
  radiogenicHeat: { icon: '☢️', title: '岩の中で生まれる熱', simple: '岩の中のウランやトリウムなどが、少しずつ熱を出しています。時間がたつと少しずつ減っていきます。', effect: '多いほど惑星の中が冷めにくく、大地が長く活発に動きます。', term: '放射性元素による発熱', unit: 'W', formula: 'H(t) = H₀ Σ fᵢ exp(−ln2·t / T½ᵢ)\n²³⁸U 44.7億年・²³⁵U 7.0億年・²³²Th 140.5億年・⁴⁰K 12.5億年', status: 'ready' },
  tectonicActivity: { icon: '🌋', title: '大地の動きの強さ', simple: '大地（プレート）がどれくらい速く動くかです。1 が今の地球です。', effect: '強いほど大陸が速く動き、山や火山・地震が増えます。0 にすると大地は止まります。', term: 'プレート運動の相対強度', unit: '現在の地球 = 1', formula: 'プレートの速さ = 基本の速さ × 強さ × √(内部熱流量 / 初期値)\n基本の速さ：海洋プレート 6 cm/年、大陸の多いプレート 2.5 cm/年', status: 'ready' },
  // ---- 地表 ----
  temp: { icon: '🌡️', title: 'はじめの温度', simple: '惑星が生まれたときの地面の温度です。', effect: 'とても熱いと地面が溶けたマグマの海になり、水はすべて湯気（水蒸気）になります。冷えると雨が降って海ができます。', term: '初期地表温度 T_s', unit: 'K（℃ = K − 273.15）', formula: '水蒸気の上限 = p_sat(T) · 4πR² / g\np_sat：Wagner & Pruß (1993) の飽和蒸気圧式', status: 'ready' },
  solidusTemperature: { icon: '🫠', title: '地面が溶けはじめる温度', simple: 'この温度より熱いと、地面の岩がどろどろに溶けます。', effect: '低くすると、より低い温度でもマグマの海になります。', term: '表面の固相線温度', unit: 'K', formula: 'T_s ≥ T_固相線 → マグマオーシャン', status: 'ready' },
  water: { icon: '💧', title: '水の量', simple: '惑星にある水の量です。1 は今の地球と同じ量です。', effect: '多いほど海が広く深くなり、陸がしずみます。', term: '水の総量（地表＋大気）', unit: 'kg（地球 ≈ 1.39×10²¹ kg）', formula: '海の体積 Σ a·max(0, s − z) = 液体の水の質量 / 1025 kg/m³', status: 'ready' },
  air: { icon: '🌫️', title: '空気の量', simple: '惑星をつつむ空気（水蒸気をのぞく）の量です。1 は今の地球と同じです。', effect: '多いほど、空気が地面を押す力（気圧）が強くなり、水が湯気になりにくくなります。', term: '乾燥大気の質量', unit: 'kg', formula: '地表気圧 P = (M大気 + M水蒸気)·g / 4πR²', status: 'ready' },
  albedo: { icon: '🪞', title: '光のはね返しやすさ', simple: '太陽の光をどれくらいはね返すかです。雪や雲が多いと白くなってよくはね返します。', effect: '高いほど、惑星があたたまりにくくなります。', term: 'ボンドアルベド A', unit: '0〜1', formula: '放射平衡温度 T_e = (S(1−A) / 4σ)^¼', status: 'ready' },
  gas: { icon: '🫧', title: '空気の成分', simple: '空気が何でできているかです。生命が生まれる前の空気には、酸素はほとんどありませんでした。', effect: '成分によって空気の重さが変わります。あたため方（温室効果）のちがいは Phase 1-7 で計算します。', term: '乾燥大気のモル分率', unit: '%', formula: '平均分子量 = Σ x_i · M_i', status: 'ready' },
  seed: { icon: '🎲', title: '惑星のタネ', simple: '陸の形を決める「タネ」の言葉です。同じタネと同じ設定なら、いつでも同じ惑星が生まれます。', effect: 'タネを変えると、陸の形や位置が変わります。', term: '乱数シード', unit: '文字列', formula: 'cyrb128 → sfc32（整数演算のみで再現可能）', status: 'ready' },
  resolution: { icon: '🔲', title: '計算のこまかさ', simple: '惑星をいくつのマス目に分けて計算するかです。', effect: 'こまかいほど正確ですが、計算と保存が重くなります。', term: 'キューブスフィア格子の解像度 N', unit: 'N×N×6 セル', formula: 'セルの大きさ ≈ (π/2)/N · R', status: 'ready' },
  composition: { icon: '🧪', title: '惑星の中身の成分', simple: '芯やマントルが、どんな成分でできているかです。', effect: '火山から出る成分や、地下の資源のもとになります。', term: '核・マントル・ケイ酸塩地球の組成', unit: '質量%', note: '地球の値（McDonough & Sun 1995 など）を保存しています。', status: 'later', phase: 'Phase 1-3 / 1-7 / 1-8' },
  greenhouse: { icon: '🧣', title: '温室効果の強さ', simple: '空気が、地面から出ていく熱をどれくらい引き止めるかです。空気が毛布のように惑星をあたためます。', effect: '強いほど惑星があたたかくなります。弱いと寒くなり、海がこおりやすくなります。', term: '灰色大気の赤外光学的厚さ τ', unit: '−（地球 ≈ 0.83）', formula: '外向き赤外放射 OLR = σT⁴ / (1 + 3τ/4)（エディントン近似）', note: '今は1つの数で近似しています。二酸化炭素や水蒸気の量から計算するのは Phase 1-7 です。プリセットの値は、その時代の推定気温に合うよう決めた仮定です。', status: 'ready' },
  timeSpeed: { icon: '⏩', title: '時間の進み方', simple: '惑星の時間を進める速さです。⏸で止まります。', effect: '×1000 だと、本物の1日が約1分半で過ぎます。「1日/秒」「1年/秒」では季節の変化、「1万年/秒」「100万年/秒」ではプレートが動いて大陸や山が変わっていくのが見られます（昼と夜は速すぎるので、まとめて表示します）。', term: '時間倍率と時間刻み', formula: '×1：10 s／×10：30 s／×100：2 min／×1000：15 min／1日/秒：6 h／1年/秒：10 日／1万年/秒：2000 年／100万年/秒：25万年（刻み）\n刻みが太陽日の1/4より短いと瞬間の日射、長いと日平均の日射。地質の速さでは年平均の日射で気候をほぼ釣り合いとして解く（長期近似）', note: '計算がおいつかないときは、刻みを大きくせずにゆっくり進みます（実際の速さを表示します）。', status: 'ready' },
  modeTemp: { icon: '🌡️', title: '気温', simple: '地面の温度です。太陽の光、空気の温室効果、海や空気が運ぶ熱から計算しています。', effect: '赤いほど暑く、青・紫ほど寒い場所です。昼と夜、夏と冬で変わります。', term: '地表温度 T_s（熱収支エンジン）', unit: 'K', formula: 'C dT/dt = (1−A)Q + F内部 − σT⁴/(1+3τ/4) + ∇·(D∇T)\nC：海 50 m・陸 1 m・マグマ 100 m ＋大気の熱容量', status: 'ready' },
  modeSun: { icon: '☀️', title: '日ざし', simple: 'いま、太陽の光がどれくらい当たっているかです。暗い所は夜です。', effect: '夏の半球ほど、また太陽が真上に近いほど強くなります。', term: '大気上端の瞬間日射量 Q', unit: 'W/m²', formula: 'Q = (L / 4πr²) · max(0, n·s)', status: 'ready' },
  iceInfo: { icon: '❄️', title: 'こおった海（海氷）', simple: '海が寒さでこおった部分です。白い氷は太陽の光をよくはね返します。', effect: '氷が増えると光をはね返して、さらに寒くなります（氷がもっと増えるくり返し）。', term: '海氷（アイス・アルベド・フィードバック）', unit: 'm', formula: '凝固点 271.35 K、凝固熱 3.34×10⁵ J/kg、最大 10 m\n反射率 A = A₀ + (0.6 − A₀)·min(1, 氷/0.5 m)', status: 'ready' },
  energy: { icon: '⚖️', title: 'エネルギー収支', simple: '惑星が受け取る熱と出ていく熱の差が、ちゃんと合っているかの点検です。', effect: '', term: 'エネルギー収支の相対誤差', formula: '|ΔH − (吸収 + 内部熱 − 放射)·Δt| / 流量\nH = Σ a (C·T − Lρ·氷 − マグマ放出熱)', note: '熱輸送は対称な流束で計算するため全球で厳密に保存されます。誤差は主に丸め誤差です。', status: 'ready' },
  modePlates: { icon: '🧩', title: 'プレート（大地のかたまり）', simple: '惑星の表面は、何枚もの大きな岩の板（プレート）でできていて、ゆっくり動いています。色ごとに別のプレートです。', effect: 'プレートが離れる所では海の底が新しく生まれ、ぶつかる所では山や火山ができ、地震が起きます。', term: 'プレートテクトニクス（剛体回転の簡略モデル）', formula: 'v = ω × r（オイラー極のまわりの回転）\n離れる→海嶺で海洋地殻を生成、近づく→沈み込み（海洋）または衝突（大陸）', status: 'ready' },
  modeGeology: { icon: '🌋', title: '火山と地震', simple: '赤い所は火山が活発、黄色い所は地震が多い場所です。どちらもプレートの境目に集まります。', effect: '', term: '火山の活動度・地震モーメント率', unit: 'N·m/年', formula: '地震モーメント率 = μ · 断層の長さ · 深さ方向の幅 · 相対速度\nμ = 3×10¹⁰ Pa、幅 30 km（沈み込み帯）／15 km', status: 'ready' },
  modeAge: { icon: '🕰️', title: '海底の年齢', simple: '海の底の岩が、生まれてから何年たったかです。海嶺で生まれ、古いほど冷えて深くしずみます。', effect: '', term: '海洋地殻の年齢と熱沈降', unit: 'Myr', formula: '水深 d(t) = 2500 + 350√t m（t < 70 Myr）、それ以降 6400 − 3200 e^(−t/62.8)（Parsons & Sclater 1977）', status: 'ready' },
  modeRock: { icon: '🧱', title: '岩石の種類', simple: '地面の岩が、どうやってできたかで色分けしています。', effect: '', term: '岩石の成因による分類', note: '玄武岩：海嶺やホットスポットで生まれた海の底の岩。大陸地殻：花崗岩〜安山岩の軽い岩。安山岩：沈み込み帯の火山弧でできる。変成岩：大陸どうしがぶつかって押しつぶされた岩。風化・堆積でできる堆積岩は Phase 1-8。', status: 'ready' },
  plates: { icon: '🧩', title: '海の底の生まれかわり', simple: 'プレートが離れる所（海嶺）では、地下からマグマが上がって新しい海の底ができます。ぶつかる所では古い海の底が地下へしずみます。', effect: '', term: '海洋地殻の生成と沈み込み', formula: '生成：海洋地殻の厚さ × 面積（海嶺）\n消滅：沈み込んだ地殻の体積\n（地球の観測：海嶺の拡大 約3 km²/年）', status: 'ready' },
  volcano: { icon: '🌋', title: '火山', simple: '海の底がしずみこむ所の上（火山の列）、海嶺、マントルから熱い流れが上がる「ホットスポット」に火山ができます。', effect: '火山の列では、軽い岩がたまって大陸が少しずつ育ちます。ホットスポットでは、プレートが動くので火山島の列ができます。', term: '火山弧・海嶺・ホットスポット火山活動', formula: '火山弧：地殻 0.4 mm/年（大陸性）\nホットスポット：玄武岩 0.5 mm/年', note: '火山ガスが空気の成分を変える計算は Phase 1-7 です。', status: 'ready' },
  modeRain: { icon: '🌧️', title: '雨の地図', simple: '1年にどれくらい雨が降るかの地図です。茶色は雨がほとんど降らない砂漠、青は雨がとても多い所です。', effect: '赤道のあたりは雨が多く、その少し外側（緯度20〜30度）は乾いた砂漠になりやすいです。山の風上は雨が多く、風下は乾きます（雨陰）。', term: '年降水量（1年の移動平均）', unit: 'mm/年', formula: '相対湿度 RH = W/W_sat > 0.7 で  dW/dt = −W·((RH−0.7)/0.3)²/4日\nW_sat = ρ_v,sat(T_a)·H_v、H_v = R_v·T_a²/(L·Γ)', status: 'ready' },
  modeWind: { icon: '🌬️', title: '風の地図', simple: '地面の近くを吹く風の向きと強さです。矢印の向きに風が流れています。', effect: '赤道の近くでは東から吹く「貿易風」、中緯度では西から吹く「偏西風」になります。地球が回っているので、風は右（南半球では左）へ曲がります。', term: '地上風（気圧傾度力・コリオリの力・摩擦のつり合い）', unit: 'm/s', formula: 'f k×v = −∇p/ρ − r v  →  v = (−rG + f k×G)/(r² + f² + cβ)\nf = 2Ω sin φ、r = 1.5×10⁻⁵（海）・3×10⁻⁵（陸）1/s', status: 'ready' },
  modePressure: { icon: '🌀', title: '気圧の地図', simple: '空気が押す力の、場所による違いです。', effect: '風は気圧の高い所から低い所へ向かって吹き、地球の回転で曲がります。', term: '海面更正気圧の偏差（大気大循環＋熱的低気圧）', unit: 'hPa', formula: 'ハドレー循環の幅 φ_H = √(5gHΔ/(3Ω²a²))（Held & Hou 1980）\n熱的な部分 p′ = −p_s·0.125·(T − T_東西平均)/T̄', status: 'ready' },
  rain: { icon: '💧', title: '水の循環（蒸発と雨）', simple: '海や地面の水が蒸発して空気に入り、風で運ばれ、雲になって雨として戻ってきます。', effect: '水が蒸発するときに熱をうばい、雨になるときに熱を放すので、熱も運ばれます。', term: '蒸発（バルク式）・移流・降水・潜熱', unit: 'mm/日', formula: 'E = ρ_a·C_E·(|v| + 3)·(q_sat(T_s) − q_a)·β、C_E = 1.3×10⁻³\n潜熱 L = 2.5×10⁶ J/kg', status: 'ready' },
  cloud: { icon: '☁️', title: '雲', simple: '空気の中の水蒸気が多くなると雲ができます。宇宙から見ると白く見えます。', effect: '雲が多い所では雨が降りやすくなります。（雲が日ざしをさえぎる効果は、今は惑星全体の反射率にまとめて入っています）', term: '雲量（Sundqvist 1989 の相対湿度による式）', unit: '0〜1', formula: 'c = 1 − √((1 − RH)/(1 − 0.6))（RH > 0.6）', status: 'ready' },
  modeWater: { icon: '💧', title: '川と湖の地図', simple: '陸に降った雨がどこへ流れるかの地図です。青い線が川、水色が湖、白は雪や氷河です。', effect: '雨は低い方へ流れて川になり、集まりながら海へ向かいます。くぼ地には水がたまって湖になり、雨の少ない所では湖が干上がります。', term: '河川流量・湖・積雪・土壌水分', unit: 'm³/s・m・mm', formula: '流れの向き：窪地を埋めた地形（Priority-Flood+ε）で低い方へ\n流量 = 上流から集まった水 ÷ 時間\n土壌 150 mm をあふれた分の 30% は地下水（時定数 2 年）、70% は川へ', status: 'ready' },
  snow: { icon: '🏔️', title: '雪と氷河', simple: '寒い所では雨のかわりに雪が降って積もります。何年も融けずに厚くなると氷河になり、ゆっくり流れます。', effect: '白い雪や氷は日ざしをよくはね返すので、さらに寒くなります。陸に氷がたまると、その分だけ海の水が減って海面が下がります。', term: '積雪・氷河・氷床（度日法）', unit: 'kg/m²（水当量）', formula: '0℃未満なら降水は雪\n融雪 = 3 kg/m²/日/K × (気温 − 0℃)、氷 7 kg/m²/日/K\n積雪 1000 kg/m² を超えた分は氷河、表面の勾配で拡散的に流れ、海に接すると分離', status: 'ready' },
  seaLevel: { icon: '🌊', title: '海面の高さ', simple: '海の水の量が変わると、海面が上がったり下がったりします。', effect: '陸に雪や氷・湖・地下水として水がたまると海面が下がり、融けて海に戻ると上がります。氷河期には海面が下がりました。', term: '海面変動（陸水の貯留による）', unit: 'm', formula: '海の水 = 初期の液体の水 + 海へ出入りした水の合計\n約0.3 m 変わるごとに海面と海岸線を計算し直す', status: 'ready' },
  modeCurrent: { icon: '🌊', title: '海流の地図', simple: '海の水の大きな流れです。矢印の向きに水が流れています。', effect: '風が海面をこすって、大きなうず（環流）ができます。地球が回っているので、うずの西側（大陸の東の岸）に強く速い流れができます（メキシコ湾流や黒潮のような流れ）。海流は暖かい水や冷たい水を運びます。', term: '風成循環（Stommel 1948）・西岸境界流', unit: 'm/s・Sv（100万 m³/s）', formula: 'r∇²ψ + β ∂ψ/∂x = curl τ / ρ₀、β = 2Ω cos φ / a\nτ = ρ_a C_D (|U| + 5) U、r = 5×10⁻⁶ 1/s\n辺の輸送 = 角の ψ の差（非発散）', status: 'ready' },
  modeSalinity: { icon: '🧂', title: '塩分の地図', simple: '海の水のしょっぱさです。', effect: '雨の少ない亜熱帯の海は蒸発で塩分が高くなり、雨の多い赤道や大きな川の河口では低くなります。塩分と水温で海水の重さ（密度）が決まります。', term: '海面塩分', unit: 'psu（‰）', formula: 'dS/dt = −∇·(S F) + K∇²S + S·(E − P − R)/(ρH)\nK = 2000 m²/s、H = 100 m、塩の総量は保存', status: 'ready' },
  co2: { icon: '🫧', title: '空気の二酸化炭素', simple: '空気の中の二酸化炭素（CO₂）の量です。CO₂ は熱を逃がしにくくする「温室効果ガス」です。', effect: '火山から CO₂ が出てくると増え、雨で岩が溶ける（風化）と海の底に石灰岩として閉じ込められて減ります。暖かいほど岩が速く溶けるので、何十万年もかけて気温が保たれます（地球の温度調節のしくみ）。', term: '炭酸塩・ケイ酸塩サイクル、CO₂ の放射強制力', unit: 'ppm・Pa・W/m²', formula: 'ΔF = 5.35·ln(C/C₀) W/m²（Myhre et al. 1998）\nΔτ = ΔF·(1 + 3τ₀/4)/(0.75·S_abs)\n大気にある割合 = 1/(1 + 50·海の量の比)', status: 'ready' },
  weathering: { icon: '🪨', title: '岩の風化と火山のガス', simple: '火山は地球の中から CO₂ を出し、雨にとけた CO₂ は岩をゆっくり溶かして海に運び、海の底で石になります。', effect: '出る量と閉じ込められる量がつり合うところで CO₂ の量が落ち着きます。暖かく雨が多いほど風化が速くなります。', term: '火山からの放出・ケイ酸塩の風化（Walker et al. 1981）', unit: 'Gt CO₂/年', formula: 'F_v = 5×10¹¹ kg/年 × 内部の熱による係数\nW = W₀ Σ_陸 (a/A₀)(P/1 m)^0.65 exp(min(T−288, 40)/13.7)(pCO₂/280 ppm)^0.3\nW₀ = 5×10¹¹ kg/年、A₀ = 1.49×10¹⁴ m²', status: 'ready' },
  erosion: { icon: '🏜️', title: '侵食と堆積', simple: '川や雨が長い時間をかけて山を削り、削られた岩くず（砂や泥）を下流へ運んで、湖や海の底にためます。', effect: '高い山ほど、川の水が多いほど速く削られます。削られた土地は、下から少し押し上げられます（地殻が軽くなるため）。河口には三角州や大陸棚ができます。何十万年もかけてゆっくり進むので、「🌋 1万年/秒」「🗺️ 100万年/秒」で見られます。', term: '河川の侵食則・斜面の拡散・堆積', unit: 'mm/年・m', formula: 'E = K·Q^0.5·S、K = 2×10⁻³ m/年/(m³/s)^0.5（凍った土地は 1/4）\n斜面：κ = 2000 m²/年\n削った体積 = たまった体積（湖 → 河口の海）', status: 'ready' },
  resources: { icon: '⛏️', title: '鉱物・資源', simple: '銅・金・すず・塩・アルミの鉱石が、できやすい場所です。', effect: '銅は火山が並ぶ山が削られた所、金やすずは川が砂をためる所、塩は雨の少ない土地の湖、アルミは暑く雨の多い土地にできやすくなります。石炭や石油は生き物がいないとできません。', term: '鉱床の有望度（斑岩銅・漂砂・蒸発岩・ボーキサイト）', unit: '0〜1', formula: '銅：[火山弧の岩]·(0.5+0.5·火山活動/0.6)·min(1, 標高/1500 m)\n金・すず：min(1, 堆積物/300 m)·(湖・浅い海・大きな川なら1)\n塩：湖·(400 − 降水 mm)/300、海は (塩分 − 37)/5\nアルミ：(気温 − 295 K)/5·(降水 − 1200 mm)/800·(1 − 侵食/0.05 mm)', note: '量（何トン）は計算しません。化石燃料・縞状鉄鉱層は生命（Phase 2）が必要です。', status: 'ready' },
  timeline: { icon: '📜', title: '地球の歴史', simple: '地球が生まれてから今までの、気温・海面・二酸化炭素・陸の氷などの変わり方と、大陸の動き・大きな出来事・保存した地点を見られます。', effect: '過去の保存地点を「見る」と、その時代の地球を読むだけで開きます（もとの歴史は変わりません）。保存していない年代は、直前の保存地点から計算し直して見られます。「別の世界線」にすると、その時点から別の歴史として続けられます。', term: '時系列・世界線', note: '記録は保存のたびに1点（最大4000点。古いほど間引く）。大陸の地図は 16×16×6 の粗い地図です。', status: 'ready' },
  region: { icon: '🔍', title: 'くわしい地形', simple: '地球全体の計算（約156 km ごと）とは別に、選んだ場所のまわりだけを約1.2 km ごとの細かい地形にして見せます。', effect: '平均の高さ・川の水の量・湖・海岸・岩石は、地球全体の計算の値に合わせて作ります。川の幅と深さは流れる水の量から、曲がり方（蛇行）は土地の平らさから決まります。', term: '地域の詳細地形（全球の計算とは分離）', formula: '川の幅 w = 4.6·Q^0.5 m、深さ d = 0.27·Q^0.4 m（Leopold & Maddock 1953）\n蛇行の波長 ≈ 11·w（Leopold & Wolman 1960）', note: '細かい起伏は地形の統計（フラクタル）に似せた推定です。地球全体の計算は書き換えません。将来、この地形の上を歩けるようにします。', status: 'ready' },
  observe: { icon: '👀', title: '観察モード', simple: 'Dropbox に保存された地球を、計算せずに見るだけのモードです。パソコンで計算中の地球を、iPhone から見るときに使います。', effect: '1分ごとに新しい保存があるかを確かめ、あれば読み込み直します。この端末では計算も保存もしないので、パソコンの計算とぶつかりません。', note: '見ている地球を自分で進めたいときは「この端末で計算する」を押します（パソコンの計算と同時には使えません）。', status: 'ready' },
  minerals: { icon: '🧪', title: '元素と鉱床', simple: '地球をつくる118の元素が、マントル・地殻・海・空気などのどこにどれだけあるかを数えています。元素は消えたり増えたりせず、場所を移るだけです。', effect: '海嶺や火山でマントルの元素が地殻に出てきて、雨と川が岩をとかして海へ運び、海の塩や岩くずがたまります。そのとちゅうで、銅や金が集まった「鉱床」ができます。鉱床はプレートに乗って動き、削られたり、沈み込んだりします。', term: '元素の貯蔵庫と流れ・鉱床（斑岩銅・海底熱水・漂砂・蒸発岩・ボーキサイト）', unit: 'kg・トン', formula: '海嶺：マグマの組成 = マントル ÷ (D + 0.1(1−D))\n火山弧：マントル × 大陸地殻/マントル の平均の比\n侵食：溶ける割合 mob は海へ、残りは堆積物\n海からの析出：海の量 ÷ 滞留時間\n斑岩銅：火山弧の銅の 0.1%、海底熱水：しみ出した金属の 0.001%（仮定）', note: '量の文献値：McDonough & Sun 1995（マントル）・Rudnick & Gao 2003（大陸地殻）。水（H₂O）は水循環で数えます。放射性元素の壊変・水素の宇宙への逃げ出し・石炭や石油（生命が必要）はまだありません。', status: 'ready' },
  disasters: { icon: '🚨', title: '災害', simple: '地震・津波・火山の噴火・洪水・干ばつ・台風（熱帯低気圧）・暴風雨・天体の衝突と、寒冷化・温暖化・氷河期・海面の変化です。どれも、置いたものではなく、大地や空の動きから起こります。', effect: '大きな噴火や天体の衝突では、空に灰やちりが広がって日ざしが弱まり、しばらく寒くなります。津波は海を伝わり、遠くの海岸にも届きます。', term: '地震（グーテンベルク・リヒター則）・津波（浅水波）・噴火（VEI）・成層圏エアロゾル・天体衝突（クレーターの式）', unit: 'M・m・VEI・km', formula: 'N(≥M₀) = Ṁ₀(1−β)/(β·M₀max^(1−β)·M₀^β)、β = 2/3\n津波の速さ √(g·水深)、高さ H = 10^(M − 5.8)/Δ km（Abe 1981）\n噴火 N(≥VEI) = 10^(1.6 − 0.75·VEI) /年、冷却 −25·τ_a W/m²\n衝突 N(>d) = 10⁻⁶·(d/1 km)⁻² /年（Collins et al. 2005 のクレーター）\n台風の最大の強さ V² = 0.9·(T_s − 200 K)/200 K·(L·q*(1 − RH) + c_p·1 K)\n暴風雨の発達の速さ σ = 0.31·g·|∂T/∂y|/(N·T)\n寒冷化・温暖化：全球の気温が基準から ±2 ℃、氷河期：陸の氷 > 5×10¹⁸ kg', note: '地震・噴火・台風・暴風雨は1年/秒以下の速さで、洪水・干ばつは1日/秒以下の速さで、天体の衝突は地質の速さでよく起こります。台風の数の係数は、現在の地球で年 約85個になるよう決めた経験的な値です。格子（約156 km）より小さい台風の目・竜巻・地すべりは表せません。', status: 'ready' },
  quake: { icon: '📳', title: '地震', simple: 'プレートの境目では、岩がひっかかってずれるときに地震が起きます。', effect: '速くぶつかる所ほど大きな地震が起きます。', term: '特徴的地震のモーメントマグニチュード', formula: 'M₀ = モーメント率 × くり返し間隔（200年：仮定）\nMw = (2/3)·log₁₀M₀ − 6.07（Hanks & Kanamori 1979）', status: 'ready' },
  organics: { icon: '🧬', title: '有機物（生命の材料）', simple: '炭素を骨組みにした分子です。アミノ酸（タンパク質の部品）・糖・核酸塩基（遺伝子の文字）・脂肪酸（膜の材料）などがあります。生き物ではありません。', effect: '雷や紫外線で空気の中にできたシアン化水素・ホルムアルデヒド、海底の熱水、隕石から海や湖に入り、熱や紫外線で少しずつ壊れます。', term: '化学進化（Phase 2-1）・前生物的化学', unit: 'mol/L（濃さ）・mol（総量）', formula: 'dA/dt = S − (k_分解(T) + k_紫外線 + k_熱水 + k_流出)·A ＋ 反応\n分解の速さ：文献の半減期2点からのアレニウスの式\n（リボース：0℃で44年・100℃で73分 Larralde 1995、アデニン：100℃で約1年 Levy & Miller 1998、ペプチド結合：25℃で約450年 Radzicka & Wolfenden 1996）\n元素 C・H・N・O・P・S の出入りを台帳で数え、保存を確かめる', note: '代表の分子（グリシン・リボース・アデニン・デカン酸・AMP）で数えます。作られる速さ（空気でのシアン化水素などの生成）は文献の範囲からの仮定で、原始の地球で実際にどれだけできたかは分かっていません。環境の水・リン酸は数えますが、環境エンジンの元素の量へはまだ戻しません（Phase 2-2 以降）。', status: 'ready' },
  reactions: { icon: '⚗️', title: '化学反応', simple: '小さな分子が集まって、生命の部品（アミノ酸・糖・核酸塩基）ができ、部品どうしがつながる反応です。', effect: '「実験で確認」は実験室で起きることが確かめられた反応です。「仮説」は、原始の地球でその道すじで進んだかが分かっていない反応です。', term: 'ストレッカー合成・ホルモース反応・HCN の重合・ヌクレオチド形成・ペプチド形成・RNA の重合', unit: 'mol/m²/年', formula: '速さ = k₂₅·exp(−Ea/R·(1/T − 1/298 K))·Π[反応物]^次数·（条件の係数）\n条件：NH₃（ストレッカー）、アルカリ性・鉱物（ホルモース）、乾湿（ペプチド・ヌクレオチド・RNA）、リン酸（ヌクレオチド）\n凍ると濃縮（×100、Bada et al. 1994 の考え方）', note: '速さの定数 k₂₅ と Ea は文献の範囲をもとにした仮定です。ホルモース反応ではリボースはわずかしかできないこと、HCN の重合は濃い HCN（0.01 M 以上）が必要なことなど、知られている難しさをそのまま残しています。', status: 'ready' },
  origin: { icon: '🌱', title: '生命誕生の候補', simple: '生命がどこで生まれたかには、いくつもの仮説があります。それぞれの仮説が必要とする条件が、その場所でどれだけそろっているかを表します。', effect: 'ピンクが濃いほど、どれかの仮説の条件がそろっています。どの仮説が正しいかは分かっていません。', term: 'アルカリ性熱水噴出孔・鉄硫黄ワールド・原始スープ・陸の温泉・粘土・シアノ硫化物・氷の中', formula: 'λ = Λ·Σ(そろい具合 × 面積 km²) /年\nP = 1 − exp(−∫λ dt)\nΛ は仮定（既定 10⁻¹⁸ /(km²·年)、専門表示の惑星カードで変更できます）', note: '「そろい具合」は仮説の論文の主張をもとにした目安で、確率ではありません。Λ には科学的な根拠のある値がありません。生命が生まれる年齢は決めていません（惑星ごとに違い、生まれないこともあります）。Phase 2-1 では生命は作りません。', status: 'ready' },
  protocells: { icon: '🫧', title: '原始細胞（膜の小さな袋）', simple: '脂肪酸（せっけんに似た分子）は、たくさん集まると自然に膜の小さな袋（小胞）になります。中に RNA などが入ると、細胞のもと（原始細胞）になると考えられています。', effect: '脂肪酸がとても濃い（約 0.02 mol/L 以上）・塩が少ない・中性に近い・熱すぎない場所でだけできます。海は塩が多く、脂肪酸もうすいので、ほとんどできません（「濃縮の問題」）。', term: '脂肪酸の小胞・臨界小胞濃度（CVC）・区画化', unit: 'mol/L', formula: 'できやすさ = x⁴/(1+x⁴) × exp(−((pH−7)/0.8)²) × 1/(1+(塩分/5)²) × 温度の係数、x = 局所の濃さ / 0.02 M\n局所の濃さ = 濃さ × 濃縮の倍率（乾湿 1+1000·乾湿、噴出孔の細孔の熱泳動 1+1000、凍結 100）', note: 'Apel, Deamer & Mautner 2002（CVC）、Monnard et al. 2002（塩で壊れる）、Mansy & Szostak 2008（熱に強い混合の膜）、Baaske et al. 2007（熱泳動の濃縮）、Damer & Deamer 2015（乾湿）。CVC・濃縮の倍率は文献の範囲からの仮定です。', status: 'ready' },
  replicator: { icon: '🟢', title: '最初の自己複製系', simple: '自分と同じものを増やせる、最初の化学のしくみです。RNA が自分を写す「RNA ワールド」と、化学反応の輪が自分を増やす「代謝が先」の考えがあり、どちらかは分かっていません。', effect: '生まれる時期は決めていません。それぞれの仮説の条件がそろうほど起こりやすく、いつ起こるかは偶然（地球のシードから決まる乱数）です。一度も生まれない惑星もあります。', term: '自己複製系・RNA ワールド・代謝が先の仮説・ポアソン過程', formula: '仮説 h の起こりやすさ λ_h = Λ·Σ(そろい具合 × 面積 km²) /年\n∫λ_h dt が しきい値 E（平均1の指数分布の乱数）を超えたら1つ生まれ、次のしきい値を足す\n場所はそろい具合 × 面積に比例して選ぶ\n生まれた場所が乾く・395 K を超えると途絶える', note: 'Λ には科学的な根拠のある値がありません（専門表示で変更できます）。区画が脂肪酸の膜の仮説（原始スープ・陸の温泉・シアノ硫化物）は、原始細胞のできやすさをかけます。増える・広がる・進化するのは Phase 2-3 以降です。', status: 'ready' },
  biosphere: { icon: '🦠', title: '生命（自己複製系・原始細胞）', simple: '最初の自己複製系が生まれると、まわりの資源を使って増え、水の流れで広がり、変異して少しずつ違う系統に分かれます。合わない環境や資源の不足で減り、絶滅することもあります。', effect: '水素で生きる型（アセトゲン型）は空気の水素を減らし、発酵型は有機物を食べて二酸化炭素と水素を出します。死骸は分解されて栄養に戻ります。', term: '個体群・代謝・遺伝・突然変異・自然選択・遺伝的浮動・系統樹', unit: 'mol C（バイオマスの炭素）', formula: 'dB/dt = min(μ·B, Y·s − m·B) − δ·B（μ：増える速さ、s：基質の供給、Y：収率、m：維持、δ：死亡）\nμ = μmax·（環境への合い方）·C/(K + C)（モノーの式）\n形質 12 個（複製速度・精度・耐熱・耐寒・耐酸・耐アルカリ・耐塩・紫外線・効率・取り込み・分解されにくさ・膜）にはすべてコストがある\n変異はランダム（環境に合わせない）、選択は増え方の違いで起こる', note: '1個体ずつではなく「セル × 系統」の集団として計算します。速さ・収率・コストなどの値は文献の桁からの仮定です。光合成・多細胞生物はまだありません。', status: 'ready' },
  molecules: { icon: '🔬', title: '分子の分布', simple: '選んだ1種類の分子が、どこに多いかを表します。', effect: '凡例の横のメニューから分子を選べます。', term: '分子ごとの濃さ', unit: 'mol/L', status: 'ready' },
  // ---- 観察画面 ----
  place: { icon: '📍', title: 'この場所のようす', simple: 'タップした場所が、海か陸か、どんな地面かを表しています。', effect: '「ここへ降りる」で、その場所の地面の近くまで近づけます。', term: '地点の環境データ', note: '専門表示にすると、標高・地殻・岩石の成分などの数値を確認できます。まだ計算していない量は「じゅんび中」と表示されます。', status: 'ready' },
  modeNormal: { icon: '🌍', title: 'いつもの見え方', simple: '岩や砂の色、海の深さで色をつけた、ふつうの見え方です。', effect: '生命が生まれる前なので、草や森はありません。', term: '岩石の種類と標高による着色', status: 'ready' },
  modeElevation: { icon: '⛰️', title: '高さの地図', simple: '海の深い所から高い山まで、高さで色分けします。', effect: '青いほど深く、白いほど高い場所です。', term: '標高（海面基準）', unit: 'm', status: 'ready' },
  modeCrust: { icon: '🪨', title: '地面の種類の地図', simple: '陸のもとになる軽い岩（だいだい色）と、海の底の重い岩（青色）を色分けします。', effect: '', term: '大陸地殻／海洋地殻（大陸らしさ k）', status: 'ready' },
  modeDepth: { icon: '🌊', title: '海の深さの地図', simple: '海の深さで色分けします。陸は灰色です。', effect: '', term: '水深', unit: 'm', status: 'ready' },
  exaggeration: { icon: '🗻', title: '山の強調', simple: '山や谷の高さを何倍に大きく見せるかです。本当の地球の山は、惑星の大きさにくらべてとても低いのです。', effect: '見た目だけが変わります。計算の結果は変わりません。', term: '鉛直誇張率', status: 'ready' },
  terrace: { icon: '🧱', title: '段々の見た目', simple: '陸を階段のような段々で表すかどうかです。おもちゃのような見た目になります。', effect: '見た目だけが変わります。', term: 'テラス表示の段差', unit: 'm', status: 'ready' },
  detail: { icon: '✨', title: '小さなでこぼこ', simple: '計算のマス目より小さい、見た目のためのでこぼこです。', effect: '見た目だけが変わります。海か陸かは計算どおりのままです。', term: '表示専用の細部ノイズ', status: 'ready' }
};

/** 「？」ボタンの HTML */
export function helpButton(id: string) {
  return `<button class="help" data-help="${id}" aria-label="説明">？</button>`;
}

/** 説明シートを開く（画面下から出る） */
export function showHelp(id: string, expert: boolean) {
  const h = HELP[id];
  if (!h) return;
  document.querySelector('.help-sheet')?.remove();
  const sheet = document.createElement('div');
  sheet.className = 'help-sheet';
  const later = h.status === 'later';
  sheet.innerHTML = `
    <div class="help-card">
      <div class="help-head"><span class="help-icon">${h.icon}</span><h3>${escapeHtml(h.title)}</h3><button class="x" aria-label="閉じる">✕</button></div>
      ${later ? `<p class="badge-later">🚧 じゅんび中：今はまだ計算に使っていません（${escapeHtml(h.phase ?? '後の段階')}で使います）</p>` : ''}
      <p>${escapeHtml(h.simple)}</p>
      ${h.effect ? `<p class="help-effect"><b>変えるとどうなる？</b><br>${escapeHtml(h.effect)}</p>` : ''}
      ${expert && (h.term || h.formula) ? `<div class="help-expert">
        <h4>🔬 専門情報</h4>
        ${h.term ? `<div><span>科学用語</span><b>${escapeHtml(h.term)}</b></div>` : ''}
        ${h.unit ? `<div><span>単位</span><b>${escapeHtml(h.unit)}</b></div>` : ''}
        ${h.formula ? `<div><span>計算式</span><pre>${escapeHtml(h.formula)}</pre></div>` : ''}
        ${h.note ? `<p class="note">${escapeHtml(h.note)}</p>` : ''}
      </div>` : h.note && !expert ? '' : ''}
    </div>`;
  const close = () => sheet.remove();
  sheet.addEventListener('click', e => { if (e.target === sheet) close(); });
  (sheet.querySelector('.x') as HTMLElement).onclick = close;
  document.getElementById('ui')!.append(sheet);
}

/** 要素の中の「？」ボタンをまとめて有効にする */
export function bindHelp(root: HTMLElement, expert: () => boolean) {
  root.addEventListener('click', e => {
    const b = (e.target as HTMLElement).closest('[data-help]') as HTMLElement | null;
    if (!b) return;
    e.preventDefault(); e.stopPropagation();
    showHelp(b.dataset.help!, expert());
  });
}

/** 専門表示の切り替え（端末に記憶。URL に ?dev を付けると常に専門表示） */
const KEY = 'earthTerrarium.expertUI';
export function loadExpert() {
  if (new URLSearchParams(location.search).has('dev')) return true;
  try { return localStorage.getItem(KEY) === '1'; } catch { return false; }
}
export function saveExpert(v: boolean) { try { localStorage.setItem(KEY, v ? '1' : '0'); } catch { /* 保存できない環境では記憶しない */ } }
