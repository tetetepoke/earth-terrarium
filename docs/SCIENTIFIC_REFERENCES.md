# SCIENTIFIC REFERENCES

「確認」欄：✅ = 一次資料のページで値を確認済み（2026-12-06）、📖 = 査読論文・教科書の標準値（文献名で記載、本文の再確認は未実施）。
値を変更するときは、この表と `src/sim/planet.ts` のコメントを同時に更新する。

## 1. 現在の地球（プリセット「現在の地球に近い惑星」・検証の基準）

| 値 | 採用値 | 出典 | 確認 |
|---|---|---|---|
| 質量 | 5.9722×10²⁴ kg | NASA Earth Fact Sheet（nssdc.gsfc.nasa.gov/planetary/factsheet/earthfact.html） | ✅ |
| 平均半径 | 6371.0 km | 同上（体積平均半径） | ✅ |
| 平均密度 | 5513 kg/m³（計算で再現） | 同上 | ✅ |
| 表面重力（平均） | 9.820 m/s²（計算で再現） | 同上 | ✅ |
| ボンドアルベド | 0.294 | 同上 | ✅ |
| 太陽放射照度 | 1361.0 W/m²（光度と距離から計算） | 同上／Kopp & Lean (2011) GRL 38, L01706 | ✅ |
| 黒体温度 | 254.0 K（計算で再現） | 同上 | ✅ |
| 軌道長半径・離心率 | 149.598×10⁶ km・0.0167 | 同上 | ✅ |
| 恒星年・恒星日 | 365.256 日・23.9345 時間 | 同上 | ✅ |
| 地軸の傾き | 23.44° | 同上 | ✅ |
| 大気の質量 | 5.1×10¹⁸ kg（乾燥大気 5.135×10¹⁸ kg を採用） | 同上／Trenberth & Smith (2005) J. Climate 18, 864 | ✅ / 📖 |
| 大気組成（乾燥） | N₂ 78.08%, O₂ 20.95%, Ar 9340 ppm, CO₂ 420 ppm | 同上 | ✅ |
| 太陽の公称光度 | 3.828×10²⁶ W | IAU 2015 Resolution B3 | 📖 |
| 月の質量・距離 | 7.346×10²² kg・384,400 km | NASA Moon Fact Sheet | 📖 |
| 海洋の体積・平均水深 | 1.335×10⁹ km³・約3.7 km | Charette & Smith (2010) Oceanography 23(2) | 📖 |
| 海洋面積 | 70.8% | NOAA ETOPO 全球起伏モデル | 📖 |
| 水の総量 | 約1.39×10²¹ kg | Shiklomanov (1993) の水の存在量（1.386×10⁹ km³） | 📖 |
| 内部熱流量 | 約47 TW | Davies & Davies (2010) Solid Earth 1, 5 | 📖 |
| 放射性発熱 | 約20 TW | KamLAND Collaboration (2011) Nature Geoscience 4, 647 | 📖 |
| 核の質量割合・組成 | 0.325、Fe 85.5% Ni 5.2% 軽元素 | McDonough (2003) Treatise on Geochemistry 2 | 📖 |
| マントル・BSE 組成 | 酸化物・元素の質量% | McDonough & Sun (1995) Chem. Geol. 120, 223 | 📖 |

## 2. 地殻と地形

| 値 | 採用値 | 出典 | 確認 |
|---|---|---|---|
| 大陸地殻の平均厚さ | 35 km（教科書値。地震学的平均は約41 km） | Turcotte & Schubert, Geodynamics（3rd ed.）／Christensen & Mooney (1995) JGR 100 | 📖 |
| 海洋地殻の厚さ | 7 km | White, McKenzie & O'Nions (1992) JGR 97 | 📖 |
| 密度 大陸地殻／海洋地殻／上部マントル | 2800 / 2900 / 3300 kg/m³ | Turcotte & Schubert | 📖 |
| 大陸地殻の面積割合（大陸棚を含む） | 約41% | Cogley (1984) Rev. Geophys. 22 | 📖 |
| 大陸地殻の平均組成 | SiO₂ 60.6 など | Rudnick & Gao (2003) Treatise on Geochemistry 3 | 📖 |
| 海洋地殻（MORB）の平均組成 | SiO₂ 50.5 など | Gale et al. (2013) G³ 14 | 📖 |
| アイソスタシー（エアリー） | e = h(1 − ρc/ρm) | Turcotte & Schubert §2 | 📖 |

## 3. 水の物性

| 値 | 出典 | 確認 |
|---|---|---|
| 飽和蒸気圧式（液体） | Wagner & Pruß (1993) J. Phys. Chem. Ref. Data 22, 783（IAPWS） | 📖（係数はテストで IAPWS 表値と0.2%以内を確認） |
| 氷の昇華圧式 | Wagner, Riethmann, Feistel & Harvey (2011) J. Phys. Chem. Ref. Data 40, 043103（IAPWS） | 📖（同上） |
| 臨界点 647.096 K・22.064 MPa | IAPWS-95 | 📖 |

## 4. 原始地球（観測で確定できない条件を含む）

| 内容 | 出典 | 不確実性 |
|---|---|---|
| 若い太陽の光度（約45億年前に現在の約70%） | Gough (1981) Solar Physics 74, 21 | 標準太陽モデルの値。初期の質量放出の有無で変わり得る |
| 44億年前の液体の水 | Wilde et al. (2001) Nature 409, 175／Mojzsis et al. (2001) Nature 409, 178 | ジルコンの酸素同位体からの推定 |
| 生命誕生前の遊離酸素はほぼ無い | Pavlov & Kasting (2002) Astrobiology 2, 27 | 硫黄の質量非依存分別。上限は現在の 10⁻⁵ 倍程度 |
| 冥王代・太古代の大陸の量 | Hawkesworth et al. (2010) J. Geol. Soc. 167 ほか | 研究者により0〜現在並みまで分かれる。プリセットでは3〜15%を仮定 |
| 初期の自転周期・月の距離 | Canup (2004) Icarus 168 ほか | 巨大衝突モデルに強く依存。プリセットの値は仮定 |
| 初期大気（CO₂・水蒸気大気） | Zahnle et al. (2010) Cold Spring Harb. Perspect. Biol. 2 | 量は不確実 |

## 5. 格子と数値計算

| 内容 | 出典 |
|---|---|
| キューブスフィア（等角） | Ronchi, Iacono & Paolucci (1996) J. Comput. Phys. 124, 93／Putman & Lin (2007) J. Comput. Phys. 227, 55 |
| 正二十面体格子（比較対象） | Sadourny, Arakawa & Mintz (1968) Tellus 20／Heikes & Randall (1995) Mon. Wea. Rev. 123 |
| 球面三角形の立体角 | Van Oosterom & Strackee (1983) IEEE Trans. Biomed. Eng. 30, 125 |
| グラディエントノイズの補間関数 | Perlin (2002) "Improving Noise", SIGGRAPH |
| 乱数 sfc32 | Chris Doty-Humphrey, PractRand |

## 6. Phase 1-2 で使用

| 内容 | 出典 |
|---|---|
| 日平均日射量の式、年平均の緯度分布 | Berger (1978) J. Atmos. Sci. 35, 2362；Hartmann, Global Physical Climatology（2nd ed.） |
| エネルギー収支モデルの拡散輸送（D ≈ 0.6 W/m²/K） | North (1975) J. Atmos. Sci. 32, 2033；North, Cahalan & Coakley (1981) Rev. Geophys. 19 |
| 灰色大気・エディントン近似 | Pierrehumbert (2010) Principles of Planetary Climate, Cambridge |
| 海の混合層の熱容量（約50 m） | Hartmann（同上） |
| 海水の凝固点・氷の凝固熱と密度 | UNESCO/TEOS-10、一般的な物性値 |
| 平衡潮汐 | Lamb, Hydrodynamics；Munk & Cartwright (1966) |
| 地球の年平均気温の比較 | NOAA NCEI Global Surface Temperature、ERA5（ECMWF） |

## 7. Phase 1-3 で使用

| 内容 | 出典 |
|---|---|
| 海洋底の深さと年齢の関係（熱沈降） | Parsons & Sclater (1977) J. Geophys. Res. 82, 803 |
| モーメントマグニチュード | Hanks & Kanamori (1979) J. Geophys. Res. 84, 2348 |
| 地震モーメント M₀ = μ·A·D | Aki (1966)；Turcotte & Schubert, Geodynamics（3rd ed.） |
| プレートの速さ（海洋 約5〜10 cm/年、大陸 約2〜3 cm/年） | DeMets, Gordon & Argus (2010) Geophys. J. Int. 181（MORVEL） |
| プレートを動かす力（スラブの引っ張りが主） | Forsyth & Uyeda (1975) Geophys. J. R. Astr. Soc. 43 |
| 放射性元素の半減期と地球の発熱 | Turcotte & Schubert（同上）；Jaupart, Labrosse, Lucazeau & Mareschal (2015) Treatise on Geophysics 7 |
| 海嶺の拡大面積（約3 km²/年）・地殻の生成量 | Parsons (1981)；Cogné & Humler (2004) |
| 地殻の厚さ（海洋 約7 km、大陸 約35 km、造山帯 最大約70 km） | Turcotte & Schubert（同上）；Laske et al. (2013) CRUST1.0 |

## 8. Phase 1-4 で使用

| 内容 | 出典 |
|---|---|
| ハドレー循環の幅（角運動量保存） | Held & Hou (1980) J. Atmos. Sci. 37, 515 |
| 弱い温度勾配の近似（熱帯の凝結熱の水平の広がり） | Sobel, Nilsson & Polvani (2001) J. Atmos. Sci. 58, 3650 |
| 赤道波の尺度（赤道変形半径） | Matsuno (1966) J. Meteor. Soc. Japan 44；Gill (1980) Q. J. R. Meteorol. Soc. 106 |
| 雲量と相対湿度 | Sundqvist (1989) Mon. Wea. Rev. 117 |
| 蒸発のバルク式（C_E ≈ 1.3×10⁻³） | Large & Pond (1982)；Hartmann, Global Physical Climatology |
| 熱の南北輸送に占める潜熱の割合 | Trenberth & Caron (2001) J. Climate 14, 3433 |
| 年降水量・可降水量の比較 | GPCP（Adler et al. 2003）、ERA5 |

## 9. Phase 1-5 で使用

| 内容 | 出典 |
|---|---|
| 窪地の処理（Priority-Flood+ε） | Barnes, Lehman & Mulla (2014) Comput. Geosci. 62, 117（考え方のみ。コードは自作） |
| 度日法の係数（雪 約3、氷 約7 mm/日/K） | Hock (2003) J. Hydrol. 282, 104 |
| 惑星の反射率の地表への感度（約0.5） | Donohoe & Battisti (2011) J. Climate 24, 4402 |
| 河川流量の比較（アマゾン川 約2×10⁵ m³/s） | Dai & Trenberth (2002) J. Hydrometeorol. 3 |

## 10. Phase 1-6 で使用

| 内容 | 出典 |
|---|---|
| 風成循環と西岸強化 | Stommel (1948) Trans. AGU 29, 202 |
| 内部の釣り合い（スヴェルドラップ） | Sverdrup (1947) PNAS 33, 318 |
| 風応力のバルク係数 | Large & Pond (1981) J. Phys. Oceanogr. 11 |
| 海水の線形の状態方程式の係数 | Vallis, Atmospheric and Oceanic Fluid Dynamics (2nd ed.) |
| 中規模の渦による水平混合（10³〜10⁴ m²/s） | Abernathey & Marshall (2013) J. Geophys. Res. 118 |
| 海の南北の熱輸送（1〜2 PW）・海面塩分の分布 | Trenberth & Caron (2001)；World Ocean Atlas |

## 11. Phase 1-7 で使用

| 内容 | 出典 |
|---|---|
| ケイ酸塩の風化による温度調節（負のフィードバック） | Walker, Hays & Kasting (1981) J. Geophys. Res. 86, 9776 |
| 風化の温度・降水・CO₂ 依存の形 | Berner (1994) Am. J. Sci. 294（GEOCARB II）；Berner & Kothavala (2001) |
| CO₂ の放射強制力 5.35 ln(C/C₀) | Myhre et al. (1998) Geophys. Res. Lett. 25, 2715 |
| 火山からの CO₂ 放出量 | Burton, Sawyer & Granieri (2013) Rev. Mineral. Geochem. 75 |
| 初期地球の CO₂ と海底の風化 | Sleep & Zahnle (2001) J. Geophys. Res. 106 |

## 12. Phase 1-8 で使用

| 内容 | 出典 |
|---|---|
| 河川の侵食則（stream power law） | Whipple & Tucker (1999) J. Geophys. Res. 104, 17661；Howard (1994) |
| 斜面の拡散 | Culling (1960)；Roering et al. (1999) |
| 侵食によるアイソスタシーの隆起 | Molnar & England (1990) Nature 346 |
| 地球の平均の侵食速度・河川の土砂の流出 | Milliman & Syvitski (1992) J. Geol. 100；Portenga & Bierman (2011) GSA Today |

## 13. Phase 1-8 後半・Phase 1-9 で使用

| 内容 | 出典 |
|---|---|
| 斑岩銅鉱床のでき方 | Sillitoe (2010) Econ. Geol. 105, 3 |
| 蒸発岩 | Warren (2010) Earth-Sci. Rev. 98 |
| ボーキサイト・ラテライト | Bárdossy & Aleva (1990) Lateritic Bauxites |
| 打ち切りグーテンベルク・リヒター則と地震モーメントの釣り合い | Kagan (2002) Geophys. J. Int. 149；Gutenberg & Richter (1944) |
| 津波マグニチュードと海岸の高さ | Abe (1981) Phys. Earth Planet. Inter. 27 |
| 噴火の規模（VEI）と頻度 | Newhall & Self (1982)；Siebert, Simkin & Kimberly (2010) Volcanoes of the World |
| 成層圏エアロゾルの放射強制力 | Hansen et al. (2005) J. Geophys. Res. 110 |
| 衝突クレーターの大きさ・エネルギー | Collins, Melosh & Marcus (2005) Meteorit. Planet. Sci. 40 |
| 小天体の衝突頻度 | Brown et al. (2002) Nature 420 |

## 14. 元素・鉱物と嵐（エンジン 1.10.0）で使用

| 内容 | 出典 |
|---|---|
| マントル＋地殻（BSE）の組成 | McDonough & Sun (1995) Chem. Geol. 120 |
| 大陸地殻の組成 | Rudnick & Gao (2003) Treatise on Geochemistry 3 |
| 中央海嶺玄武岩の組成 | Gale et al. (2013) G³ 14 |
| 海水の組成 | Li (2000) A Compendium of Geochemistry；Pilson (2013) |
| 川の溶存/懸濁の比 | Gaillardet, Dupré, Louvat & Allègre (1999) Chem. Geol. 159 |
| 海の滞留時間 | Broecker & Peng (1982) Tracers in the Sea |
| 熱水の金属の流量 | Elderfield & Schultz (1996) Annu. Rev. Earth Planet. Sci. 24 |
| 海底熱水鉱床の総量 | Hannington et al. (2011) Geology 39 |
| 火山のガス（N・S・Cl） | Fischer (2008) Geochem. J. 42；Halmer et al. (2002) |
| 熱帯低気圧のポテンシャル強度 | Bister & Emanuel (1998) Meteorol. Atmos. Phys. 65；Emanuel (2000) MWR 128 |
| 熱帯低気圧の発生指数 | Emanuel & Nolan (2004) |
| 温帯低気圧の成長率 | Eady (1949) Tellus 1；Lindzen & Farrell (1980) |

## 15. Phase 1-10（科学的精度の改善）で使用

| 内容 | 出典 |
|---|---|
| 大陸の縁の引き伸ばし | McKenzie (1978) EPSL 40 |
| アイソスタシーと水の重さ | Turcotte & Schubert (2002) Geodynamics |
| 渦による湿った静的エネルギーの拡散 | Frierson, Held & Zurita-Gotor (2007) J. Atmos. Sci. 64 |
| 熱塩循環の箱モデル | Stommel (1961) Tellus 13 |
| 水蒸気・気温減率のフィードバック | IPCC AR6 WG1 第7章 (2021) |
| 雲の放射の効果 | Loeb et al. (2009) J. Climate 22 |
| 氷河の侵食則 | Humphrey & Raymond (1994) J. Glaciol. 40 |
| 世界の川の土砂 | Milliman & Syvitski (1992) J. Geol. 100 |
| ドレーク海峡（海が一周する緯度帯）の効果 | Toggweiler & Samuels (1995) Deep-Sea Res. 42 |
| 太陽の明るさの進化 | Gough (1981) Solar Physics 74 |
| 川の水理幾何 | Leopold & Maddock (1953) USGS PP 252 |
| 蛇行の波長 | Leopold & Wolman (1960) GSA Bull. 71 |
| 塑性体の氷床の形 | Nye (1951) Proc. R. Soc. A 207；Paterson (1994) The Physics of Glaciers |
| 濃い CO₂ の放射強制力 | Byrne & Goldblatt (2014) GRL 41 |
| CH₄ の放射強制力 | Myhre et al. (1998) GRL 25 |
| 温室効果の内訳 | Schmidt et al. (2010) JGR 115 |
| 付加体・沈み込み浸食 | Scholl & von Huene (2007) GSA Mem. 200；Clift & Vannucchi (2004) Rev. Geophys. 42 |

## 15b. 生命エンジン Phase 2-1（化学進化、src/life/）

すべて 📖（文献名で記載、本文の再確認は未実施）。値の多くは文献の桁からの仮定（docs/LIFE_ENGINE.md に仮定を明記）。

| 用途 | 文献 |
| --- | --- |
| 分解の半減期 | Larralde, Robertson & Miller (1995) PNAS 92（リボース）；Levy & Miller (1998) PNAS 95（核酸塩基）；Radzicka & Wolfenden (1996) JACS 118（ペプチド結合）；Miyakawa, Cleaves & Miller (2002) Orig. Life Evol. Biosph. 32（HCN）；Vallentyne (1964)・Bada（アミノ酸の熱分解）；Li & Breaker (1999) JACS 121（RNA） |
| 反応 | Strecker (1850)；Miller (1953) Science 117；Butlerow (1861)；Breslow (1959) Tetrahedron Lett.；Ricardo et al. (2004) Science 303；Oró (1960)；Sanchez, Ferris & Orgel (1967) J. Mol. Biol. 30；Fuller, Sanchez & Orgel (1972) J. Mol. Evol. 1；Powner, Gerland & Sutherland (2009) Nature 459；Lahav, White & Chang (1978) Science 201；Leman, Orgel & Ghadiri (2004) Science 306；Ferris et al. (1996) Nature 381；Da Silva, Maurel & Deamer (2015) J. Mol. Evol. 80 |
| 供給 | Chameides & Walker (1981) Orig. Life 11（雷の HCN）；Zahnle (1986) JGR 91；Tian et al. (2011) Astrobiology；Pinto, Gladstone & Yung (1980) Science 210（HCHO）；Brandes et al. (1998) PNAS 95（熱水の NH₃）；McCollom, Ritter & Simoneit (1999) Orig. Life Evol. Biosph. 29（脂肪酸）；Chyba & Sagan (1992) Nature 355（隕石の有機物）；Callahan et al. (2011) PNAS 108（隕石の核酸塩基） |
| 熱水・環境 | Stribling & Miller (1987) Orig. Life 17（熱水の循環で有機物が壊れる）；Kelley et al. (2001) Nature 412（Lost City）；Kasting (1993) Science 259（O₂ が無いとオゾンが無い）；Grotzinger & Kasting (1993) J. Geol. 101（CO₂ と海の pH）；Pasek (2008) PNAS 105（リン酸の問題）；Hanczyc, Fujikawa & Szostak (2003) Science 302（脂肪酸の小胞） |
| 起源の仮説 | Russell & Martin (2004) TIBS 29；Lane & Martin (2012) Cell 151；Wächtershäuser (1988) Microbiol. Rev. 52；Huber & Wächtershäuser (1997) Science 276；Oparin (1924)；Haldane (1929)；Deamer & Damer (2015)；Van Kranendonk et al. (2017) Astrobiology 17；Cairns-Smith (1982)；Patel et al. (2015) Nat. Chem. 7；Bada, Bigham & Miller (1994) PNAS 91；Trinks et al. (2005)；Attwater et al. (2013) Nat. Commun. 4 |

## 15c. Phase 2-2（原始細胞・自己複製系・光化学・重爆撃）

すべて 📖。

| 用途 | 文献 |
| --- | --- |
| 脂肪酸の小胞 | Apel, Deamer & Mautner (2002) Biochim. Biophys. Acta 1559；Monnard, Apel, Kanavarioti & Deamer (2002) Astrobiology 2；Morigaki & Walde (2007) Curr. Opin. Colloid Interface Sci. 12；Mansy & Szostak (2008) PNAS 105；Maurer & Nguyen (2016) Life 6；Deamer (1985) Nature 317；Deamer & Pashley (1989) Orig. Life Evol. Biosph. 19 |
| 濃縮 | Baaske et al. (2007) PNAS 104（熱泳動）；Mast et al. (2013) PNAS 110；Damer & Deamer (2015) Life 5 |
| 区画と複製 | Szostak, Bartel & Luisi (2001) Nature 409；Takai et al. (2008) PNAS 105（122 ℃） |
| 衝突の頻度 | Neukum, Ivanov & Hartmann (2001) Space Sci. Rev. 96；Bottke & Norman (2017) Annu. Rev. Earth Planet. Sci. 45 |
| 光化学 | Walker (1977) *Evolution of the Atmosphere*；Hunten (1973) J. Atmos. Sci. 30；Holland (2002) GCA 66；Kasting (1993) Science 259；Kasting (2005) Precambrian Res. 137；Zahnle et al. (2020) Planet. Sci. J. 1；Wordsworth & Pierrehumbert (2013) Science 339；Parkos et al. (2018) JGR Planets 123 |

## 15d. Phase 2-3（自己複製・代謝・遺伝・自然選択）

すべて 📖。

| 用途 | 文献 |
| --- | --- |
| 増殖 | Monod (1949) Annu. Rev. Microbiol. 3（モノーの式）；Tilman (1982) *Resource Competition and Community Structure*（R*） |
| 代謝 | Martin & Russell (2007) Phil. Trans. R. Soc. B 362（アセトゲン・ウッド・リュングダール経路）；Heijnen & van Dijken (1992) Biotechnol. Bioeng. 39（バイオマスの組成・収率）；Thauer, Jungermann & Decker (1977) Bacteriol. Rev. 41（発酵のエネルギー）；Kharecha, Kasting & Siefert (2005) Geobiology 3（水素を食べる生物圏と大気） |
| 遺伝・選択 | Eigen (1971) Naturwissenschaften 58（誤りのしきい値）；Pfeiffer, Schuster & Bonhoeffer (2001) Science 292（速さと収率のトレードオフ）；Kimura (1983) *The Neutral Theory of Molecular Evolution*（浮動） |
| 耐性・寿命 | Takai et al. (2008) PNAS 105（122 ℃）；Li & Breaker (1999) JACS 121（RNA の加水分解） |

## 15e. Phase 2-4（生命と惑星の双方向の生態系）

すべて 📖。

| 用途 | 文献 |
| --- | --- |
| メタン生成・CH₄ と気候 | Thauer et al. (2008) Nat. Rev. Microbiol. 6（メタン生成の経路とエネルギー）；Ueno et al. (2006) Nature 440（35億年前のメタン生成の痕跡、議論あり）；Kasting (2005) Precambrian Res. 137（生物のいない CH₄ と気候）；Kharecha, Kasting & Siefert (2005) Geobiology 3（初期の生物圏の CH₄・H₂） |
| 酸素を出さない光合成 | Blankenship (2014) *Molecular Mechanisms of Photosynthesis*（緑色硫黄細菌・紅色細菌）；Canfield, Rosing & Bjerrum (2006) Phil. Trans. R. Soc. B 361（初期の生産量の見積もり） |
| 硫黄の循環 | Shen et al. (2001) Nature 410（35億年前の硫酸還元の痕跡、議論あり）；Crowe et al. (2014) Science 346（太古代の海の硫酸は非常に少ない）；Habicht et al. (2002) Science 298 |
| 窒素固定 | Postgate (1982) *The Fundamentals of Nitrogen Fixation*（ニトロゲナーゼのコスト）；Stüeken et al. (2015) Nature 520（32億年前の窒素固定の痕跡） |
| 有機炭素の埋没 | Berner (1982) Am. J. Sci. 282（生産の約 0.1% が埋没）；Hedges & Keil (1995) Mar. Chem. 49 |
| 岩石の風化と水の中和 | Berner & Berner (2012) *Global Environment: Water, Air, and Geochemical Cycles*（ケイ酸塩の風化と地下水の pH） |

## 15f. Phase 2-5（酸素・鉄・好気呼吸・気候の収束）

すべて 📖。

| 用途 | 文献 |
| --- | --- |
| 酸素発生型光合成・大酸化イベント | Lyons, Reinhard & Planavsky (2014) Nature 506；Fischer, Hemp & Johnson (2016) Annu. Rev. Earth Planet. Sci. 44（光化学系IIの起源）；Catling & Claire (2005) EPSL 237；Holland (2006) Phil. Trans. R. Soc. B 361 |
| O₂ と CH₄ の光化学・オゾン | Goldblatt, Lenton & Watson (2006) Nature 443（酸素の双安定とオゾンの遮蔽）；Claire, Catling & Zahnle (2006) Geobiology 4；Kasting & Donahue (1980) JGR 85 |
| 酸化的風化 | Berner (2006) GCA 70；Bolton, Berner & Petsch (2006) Am. J. Sci. 306 |
| 鉄の循環・縞状鉄鉱層 | Holland (1984) *The Chemical Evolution of the Atmosphere and Oceans*；Widdel et al. (1993) Nature 362（鉄を酸化する光合成）；Kappler et al. (2005) Geology 33；Lovley (1991) Microbiol. Rev. 55（鉄還元）；Vargas et al. (1998) Nature 395；Millero, Sotolongo & Izaguirre (1987) GCA 51（Fe²⁺ の酸化の速さ）；Rickard & Luther (2007) Chem. Rev. 107（黄鉄鉱）；Elderfield & Schultz (1996) Annu. Rev. Earth Planet. Sci. 24（熱水の鉄） |
| 熱力学の制限 | Jin & Bethke (2003) Appl. Environ. Microbiol. 69；Schink (1997) Microbiol. Mol. Biol. Rev. 61 |
| 酸素の毒性 | Brune, Frenzel & Cypionka (2000) FEMS Microbiol. Rev. 24 |
| 硫黄の割合 | Pavlov & Kasting (2002) Astrobiology 2 |
| 雲が地表の反射率の変化を隠す割合 | Donohoe & Battisti (2011) J. Climate 24 |

## 15g. Phase 2-6（気候の原因の修正・海の3層・窒素の循環・進化の刻み依存）

| 内容 | 文献 |
| --- | --- |
| 地表の放射 396 W/m²・外向き放射 239 W/m²（基準の k₀） | Trenberth, Fasullo & Kiehl (2009) BAMS 90 |
| 雪氷の短波の放射効果（陸 −2.6 W/m²） | Singh, Flanner & Perket (2015) The Cryosphere 9, 2057–2070 |
| 海氷の放射効果・北半球の雪氷の放射強制 | Hudson (2011) JGR 116；Flanner et al. (2011) Nature Geosci. 4 |
| 太陽の高さによる反射率（雲・晴れた空） | Lacis & Hansen (1974) J. Atmos. Sci. 31 |
| 海面の反射率の太陽高度依存 | Briegleb, Minnis, Ramanathan & Harrison (1986) J. Clim. Appl. Meteor. 25 |
| 惑星の反射率への地表の寄与（雲が隠す割合） | Donohoe & Battisti (2011) J. Climate 24；Qu & Hall (2005) J. Climate 18 |
| 場所ごとの温室効果（熱帯の k が小さい） | Raval & Ramanathan (1989) Nature 342；CERES EBAF（NASA） |
| 深層の水の平均年齢（換気 約千年） | Primeau (2005) J. Phys. Oceanogr. 35 |
| 海底の酸素の取り込み | Glud (2008) Mar. Biol. Res. 4 |
| 輸出生産と沈降による分解（Martin 曲線） | Martin, Knauer, Karl & Broenkow (1987) Deep-Sea Res. 34 |
| 有機炭素の保存・埋没の割合 | Hedges & Keil (1995) Mar. Chem. 49 |
| 硝化菌の収率 | Bock & Wagner (2006) *The Prokaryotes*（Oxidation of inorganic nitrogen compounds） |
| 脱窒と酸素の抑制 | Seitzinger (1988) Limnol. Oceanogr. 33；Zumft (1997) Microbiol. Mol. Biol. Rev. 61 |
| 窒素循環の進化（硝化・脱窒は酸素の後） | Canfield, Glazer & Falkowski (2010) Science 330；Stüeken et al. (2016) Earth-Sci. Rev. 160 |

## 15h. Phase 2-7（酸素・リン・硫黄のフィードバック、析出の解き方）

| 内容 | 文献 |
| --- | --- |
| 有機炭素の埋没の効率と O₂（酸素にさらされる時間） | Hartnett, Keil, Hedges & Devol (1998) Nature 391；Canfield (1994) Chem. Geol. 114 |
| 埋没する有機物の C/P と O₂（無酸素でのリンの再生） | Ingall & Van Cappellen (1990) GCA 54；Van Cappellen & Ingall (1994, 1996) Paleoceanography 9・Science 271 |
| 黄鉄鉱の酸化的風化 | Berner (2006) GCA 70；Bolton, Berner & Petsch (2006) Am. J. Sci. 306；Lasaga & Ohmoto (2002) GCA 66 |
| 海のリンの滞留時間 | Ruttenberg (2003) Treatise on Geochemistry 8 |
| 子午面の熱輸送の観測 | Trenberth & Caron (2001) J. Climate 14 |
| 酸素の安定のしくみ（COPSE の考え方） | Bergman, Lenton & Watson (2004) Am. J. Sci. 304；Lenton & Watson (2000) GBC 14 |

## 15i. Phase 2-8（地殻の還流・沈み込みの浮力）

| 内容 | 文献 |
| --- | --- |
| 地殻の還流の量（堆積物の沈み込み 1.65・前弧の侵食 1.3・下部地殻の剥離 約1.1・衝突帯 0.4 km³/年）、必要な火山弧の生産 約3.8 km³/年 | Clift, Vannucchi & Phipps Morgan (2009) Earth-Sci. Rev. 97, 80–104 |
| 火山弧の生産 約2.7 km³/年・沈み込み帯の還流 約2.5 km³/年 | Scholl & von Huene (2009) Geol. Soc. London Spec. Publ. 318 |
| 浮力：大陸・島弧の地殻は約 15 km より厚いと沈み込み帯を詰まらせ、玄武岩の海洋台地（約 17 km）は沈み込む | Cloos (1993) GSA Bull. 105, 715–737 |
| 下部地殻の剥離（エクロジャイト化） | Kay & Kay (1993) Tectonophysics 219 |
| 海洋底の生成 約3 km²/年 | Parsons (1982) JGR 87；Rowley (2002) GSA Bull. 114 |

## 15j. Phase 2-9（光合成の絶滅の原因・氷河の侵食・水蒸気の鉛直の分布）

- Cook, S. J., Swift, D. A., Kirkbride, M. P., Knight, P. G. & Waller, R. I. (2020) The empirical basis for modelling glacial erosion rates. *Nature Communications* 11, 759. — 氷河の侵食 E = K_G·U^0.65（38 の氷河）。
- Budd, W. F. & Warner, R. C. (1996) A computer scheme for rapid calculations of balance-flux distributions. *Annals of Glaciology* 23, 21–27. — 氷の釣り合いの流量・速さ。
- Cuffey, K. M. & Paterson, W. S. B. (2010) *The Physics of Glaciers*, 4th ed. — 氷の熱伝導率・圧力融点・底の温度と滑り。
- Hallet, B., Hunter, L. & Bogen, J. (1996) Rates of erosion and sediment evacuation by glaciers: a review of field data and their implications. *Global and Planetary Change* 12, 213–235. — 温暖氷河と凍りついた氷河の侵食の違い。
- Humphrey, N. F. & Raymond, C. F. (1994) Hydrology, erosion and sediment production in a surging glacier. *Journal of Glaciology* 40, 539–552. — 以前の線形の侵食の式。
- Smith, R. B. (1979) The influence of mountains on the atmosphere. *Advances in Geophysics* 21, 87–230. — 山による流れのせき止め（フルード数）。
- Bird, P. (2003) An updated digital model of plate boundaries. *Geochemistry, Geophysics, Geosystems* 4, 1027. — プレートの数と面積の分布（確認のみ）。
- Milliman, J. D. & Syvitski, J. P. M. (1992) — 世界の川が運ぶ土砂（確認のみ、既出）。

## 15k. Phase 2-10（酸素の循環・リン・雲）

- Heijnen, J. J. & van Dijken, J. P. (1992) In search of a thermodynamic description of biomass yields for the chemotrophic growth of microorganisms. *Biotechnology and Bioengineering* 39, 833–858. — 収率とギブズエネルギーの散逸の相関。
- Roden, E. E. & Jin, Q. (2011) Thermodynamics of microbial growth coupled to metabolism of glucose, ethanol, short-chain organic acids, and hydrogen. *Applied and Environmental Microbiology* 77, 1907–1909. — 収率と異化のエネルギー（確認）。
- Bjerrum, C. J. & Canfield, D. E. (2002) Ocean productivity before about 1.9 Gyr ago limited by phosphorus adsorption onto iron oxides. *Nature* 417, 159–162. — リンの鉄酸化物への吸着。
- Feely, R. A., Trefry, J. H., Lebon, G. T. & German, C. R. (1998) The relationship between P/Fe and V/Fe ratios in hydrothermal precipitates and dissolved phosphate in seawater. *Geophysical Research Letters* 25, 2253–2256. — 分配係数 K_D。
- Roden, E. E. & Edmonds, J. W. (1997) Phosphate mobilization in iron-rich anaerobic sediments: microbial Fe(III) oxide reduction versus iron-sulfide formation. *Archiv für Hydrobiologie* 139, 347–378. — 鉄還元でリンが戻る。
- Rye, R. & Holland, H. D. (1998) Paleosols and the evolution of atmospheric oxygen: a critical review. *American Journal of Science* 298, 621–672. — 古土壌の鉄と O₂。
- Lécuyer, C. & Ricard, Y. (1999) Long-term fluxes and budget of ferric iron. *Earth and Planetary Science Letters* 165, 197–211. — 地殻・マントルの三価鉄（確認）。
- Holland, H. D. (2002) Volcanic gases, black smokers, and the Great Oxidation Event. *Geochimica et Cosmochimica Acta* 66, 3811–3826. — 還元剤の流れと埋没の釣り合い。
- Catling, D. C., Zahnle, K. J. & McKay, C. P. (2001) Biogenic methane, hydrogen escape, and the irreversible oxidation of early Earth. *Science* 293, 839–843.
- Johnson, J. E. et al. (2013) Manganese-oxidizing photosynthesis before the rise of cyanobacteria. *PNAS* 110, 11238–11243. ／ Fischer, W. W., Hemp, J. & Johnson, J. E. (2016) Evolution of oxygenic photosynthesis. *Annual Review of Earth and Planetary Sciences* 44, 647–683.
- Slingo, J. M. (1987) The development and verification of a cloud prediction scheme for the ECMWF model. *QJRMS* 113, 899–927. — 対流の雲と降水。
- Klein, S. A. & Hartmann, D. L. (1993) The seasonal cycle of low stratiform clouds. *Journal of Climate* 6, 1587–1606. — 下層雲と下層の安定度。
- Sundqvist, H., Berge, E. & Kristjánsson, J. E. (1989) Condensation and cloud parameterization studies with a mesoscale numerical weather prediction model. *Monthly Weather Review* 117, 1641–1657.
- Sobel, A. H., Nilsson, J. & Polvani, L. M. (2001) The weak temperature gradient approximation and balanced tropical moisture waves. *JAS* 58, 3650–3665. ／ Wood, R. & Bretherton, C. S. (2006) On the relationship between stratiform low cloud cover and lower-tropospheric stability. *Journal of Climate* 19, 6425–6432.
- Loeb, N. G. et al. (2009) Toward optimal closure of the Earth's top-of-atmosphere radiation budget. *Journal of Climate* 22, 748–766. — 雲の放射。
- Mooney, W. D., Laske, G. & Masters, T. G. (1998) CRUST 5.1: A global crustal model at 5°×5°. *JGR* 103, 727–747. — 堆積層の密度。
- Brady, P. V. & Gíslason, S. R. (1997) Seafloor weathering controls on atmospheric CO₂ and global climate. *Geochimica et Cosmochimica Acta* 61, 965–973. — 海底の風化の CO₂・温度依存。
- Krissansen-Totton, J. & Catling, D. C. (2017) Constraining climate sensitivity and continental versus seafloor weathering using an inverse geological carbon cycle model. *Nature Communications* 8, 15423.
- Clift, P. & Vannucchi, P. (2004) Controls on tectonic accretion versus erosion in subduction zones. *Reviews of Geophysics* 42, RG2001. — 沈み込む堆積物。

## 15l. Phase 2-11（地殻の収支・堆積物・窒素と炭素・CO・酸素発生型光合成の設計）
- Rudnick, R. L. & Fountain, D. M. (1995) Rev. Geophys. 33, 267；Rudnick & Gao (2003) Treatise on Geochemistry 3：下部地殻は大陸地殻の約 1/3、苦鉄質
- Kay, R. W. & Kay, S. M. (1993) Tectonophysics 219, 177；Krystopowicz, N. J. & Currie, C. A. (2013) EPSL 361, 195：エクロジャイト化した下部地殻の剥離
- Clark, M. K. & Royden, L. H. (2000) Geology 28, 703：チベットの下部地殻の流動
- Scholl, D. W. & von Huene, R. (2009) Geol. Soc. Spec. Publ. 318：大陸地殻の生成と還流の収支
- Cloos, M. & Shreve, R. L. (1988) PAGEOPH 128；von Huene, R. & Scholl, D. W. (1991) Rev. Geophys. 29, 279；Clift, P. & Vannucchi, P. (2004) Rev. Geophys. 42, RG2001：沈み込み帯の通り道・付加
- Allen, P. A. & Allen, J. R. (2013) Basin Analysis, 3rd ed.：堆積物の荷重による沈降・圧密；Kennett, J. (1982) Marine Geology：大陸棚・斜面の幅
- Halama, R. & Bebout, G. E. (2021) Space Sci. Rev. 217, 45 (DOI 10.1007/s11214-021-00826-7)：窒素・炭素の沈み込みと深い循環；Busigny, V. et al. (2003) EPSL 215, 27；Bebout, G. E. & Fogel, M. L. (1992) GCA 56, 2839
- Kelemen, P. B. & Manning, C. E. (2015) PNAS 112, E3997：沈み込み帯の炭素の出入り；Kerrick, D. M. & Caldeira, K. (1998) Chem. Geol. 145, 213：変成の CO₂；Burton, M. R. et al. (2013) Rev. Mineral. Geochem. 75, 323；Fischer, T. P. (2008) Geochem. J. 42, 21
- Horne, J. & Goldblatt, C. (2024) EONS, Geochem. Geophys. Geosyst. (DOI 10.1029/2023GC011252)：大酸化イベントの遅れと陸の有機物・リン
- Kasting, J. F. (1990) Orig. Life Evol. Biosph. 20, 199；Kasting (2014) GSA Spec. Pap. 504；Batalha, N. et al. (2015) Icarus 258, 337：CO の光化学と CO の暴走
- Fischer, W. W., Hemp, J. & Johnson, J. E. (2016) Annu. Rev. Earth Planet. Sci. 44, 647；Fischer et al. (2015) Orig. Life Evol. Biosph. 45, 351；Cardona, T. (2016) Front. Plant Sci. 7, 257：酸素発生型光合成の進化（設計のみ）

## 16. 今後参照する予定

- 気候の比較：NOAA の全球気温、ERA5（ECMWF）。
- 侵食：Braun & Willett (2013) Geomorphology 180–181（stream power）、Barnes et al. (2014) Comput. Geosci. 62（Priority-Flood）。
