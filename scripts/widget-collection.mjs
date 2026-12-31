// Gera as animações e os layouts do widget Coleção que gira
// (res/anim/coll_*.xml e res/layout/widget_collection_*.xml).
// Uso: node scripts/widget-collection.mjs
//
// As posições saem das medidas de CoverWidgets (FAN_SPREAD, FAN_RISE,
// BOOK_FAN_SPREAD e BOOK_FAN_WIDTH): na caixa do leque (2 : 1,64), a capa lisa
// tem w = 0,48 da largura, o livro 0,465, e a altura é 0,82 da largura. Cada animação parte da pose do lugar
// de onde o livro veio e termina na pose em que ele está desenhado.
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const res = fileURLToPath(new URL('../src-tauri/gen/android/app/src/main/res/', import.meta.url));
const looks = {
  flat: { dx: 0.42 * 0.48, cy: 0.5 - (0.03 * 0.48) / 0.82 },
  book: { dx: 0.46 * 0.465, cy: 0.5 },
};
const names = ['f', 'l', 'r']; // frente, esquerda, direita
const pose = (look, p) => ({
  x: [0.5, 0.5 - looks[look].dx, 0.5 + looks[look].dx][p],
  a: [0, -10, 10][p],
  k: [1, 0.92, 0.92][p],
});
const pct = (v) => (v * 100).toFixed(3) + '%';
const D = 420;
const NS = 'http://schemas.android.com/apk/res/android';
// [lugar, de onde veio], de baixo para cima: os dois que cruzam por trás,
// os dois que vão para trás e os dois que vêm para a frente.
const order = [[1, 2], [2, 1], [2, 0], [1, 0], [0, 1], [0, 2]];
const ease = '@android:anim/accelerate_decelerate_interpolator';

for (const look of Object.keys(looks)) {
  const cy = pct(looks[look].cy);
  for (const [to, from] of order) {
    const a = pose(look, to), b = pose(look, from), cx = pct(a.x);
    const cross = to !== 0 && from !== 0;
    const k = +(b.k / a.k).toFixed(5);
    let s = `<?xml version="1.0" encoding="utf-8"?>
<!-- Gerado por scripts/widget-collection.mjs. O livro desenhado no lugar ${names[to]}
     parte de onde estava (${names[from]}) e vai até lá. -->
<set xmlns:android="${NS}" android:shareInterpolator="false" android:duration="${D}">\n`;
    if (cross) s += `    <!-- Por trás do livro da frente, um pouco menor no caminho. -->
    <scale android:fromXScale="1" android:toXScale="0.86" android:fromYScale="1" android:toYScale="0.86"
        android:pivotX="${cx}" android:pivotY="${cy}" android:duration="${D}" android:interpolator="@anim/coll_arc" />\n`;
    s += `    <rotate android:fromDegrees="${b.a - a.a}" android:toDegrees="0" android:pivotX="${cx}" android:pivotY="${cy}"
        android:duration="${D}" android:interpolator="${ease}" />
    <scale android:fromXScale="${k}" android:toXScale="1" android:fromYScale="${k}" android:toYScale="1"
        android:pivotX="${cx}" android:pivotY="${cy}" android:duration="${D}" android:interpolator="${ease}" />
    <translate android:fromXDelta="${pct(b.x - a.x)}" android:toXDelta="0"
        android:duration="${D}" android:interpolator="${ease}" />\n`;
    if (cross) s += `    <translate android:fromYDelta="0" android:toYDelta="-4%" android:duration="${D}" android:interpolator="@anim/coll_arc" />\n`;
    s += `</set>\n`;
    writeFileSync(`${res}anim/coll_${look}_${names[to]}_${names[from]}.xml`, s);
  }

  let l = `<?xml version="1.0" encoding="utf-8"?>
<!-- Gerado por scripts/widget-collection.mjs: o widget Coleção que gira
     (CoverWidgets.renderCollection). Cada camada mostra o livro que chegou a
     um lugar vindo de outro e o anima de lá; só uma camada por lugar aparece.
     De baixo para cima: as duas que cruzam por trás, as duas que vão para
     trás e as duas que vêm para a frente. Por cima, os três lugares de toque. -->
<FrameLayout xmlns:android="${NS}"
    android:id="@+id/collection_root"
    android:layout_width="match_parent"
    android:layout_height="match_parent"
    android:clipChildren="false"
    android:clipToPadding="false">\n`;
  for (const [to, from] of order) {
    const n = `${names[to]}_${names[from]}`;
    l += `    <ViewFlipper
        android:id="@+id/flip_${n}"
        android:layout_width="match_parent"
        android:layout_height="match_parent"
        android:clipChildren="false"
        android:animateFirstView="false"
        android:inAnimation="@anim/coll_${look}_${n}">
        <ImageView android:id="@+id/img_${n}" android:layout_width="match_parent" android:layout_height="match_parent" android:scaleType="fitXY" />
        <FrameLayout android:layout_width="match_parent" android:layout_height="match_parent" />
    </ViewFlipper>\n`;
  }
  l += `    <LinearLayout android:layout_width="match_parent" android:layout_height="match_parent" android:orientation="horizontal">
        <FrameLayout android:id="@+id/zone_left" android:layout_width="0dp" android:layout_height="match_parent" android:layout_weight="26" />
        <FrameLayout android:id="@+id/zone_front" android:layout_width="0dp" android:layout_height="match_parent" android:layout_weight="48" />
        <FrameLayout android:id="@+id/zone_right" android:layout_width="0dp" android:layout_height="match_parent" android:layout_weight="26" />
    </LinearLayout>
</FrameLayout>\n`;
  writeFileSync(`${res}layout/widget_collection_${look}.xml`, l);
}

writeFileSync(`${res}anim/coll_arc.xml`, `<?xml version="1.0" encoding="utf-8"?>
<!-- Gerado por scripts/widget-collection.mjs: vai e volta uma vez (o arco do
     livro que cruza por trás). -->
<cycleInterpolator xmlns:android="${NS}" android:cycles="0.5" />\n`);
