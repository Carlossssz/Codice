# Virada de página do Google Play Livros (análise)

Análise estática do APK do Google Play Livros (sha256 `98e56c5d…5b23`) com o REA (provedor JADX headless 0.8.0) e o JADX 1.5.7, em 06/12/2026. Nada foi executado.

## Onde fica

- `PagesView3D` (GLSurfaceView, OpenGL ES 2). Renderizador interno: `PageTurnRenderer` (ofuscado como `abcy`), cena `PageTurnScene` (`abcz`), folha `Page` (`abbv`).
- Shaders em `res/*.glsl` (curved_1/2_texture, flat_1/2_texture e as variantes "glow" do modo noturno).

## Geometria

- A folha é uma **faixa de 101 × 2 vértices** (`GL_TRIANGLE_STRIP`, 202 vértices). A coordenada de textura vai de u = 0 a 1 em passos de 0,01, e v vale 0 ou 1.
- A dobra **não é simulação física nem cilindro**. É um **perfil 2D (x, z)** visto de cima, esticado na vertical: posição = (perfil(u).x, v, −perfil(u).z). A dobra é sempre paralela à lombada, sem canto diagonal.
- O perfil vem do recurso `R.array.bezier`, com 264 inteiros (× 0,001) = **11 quadros-chave × 3 Béziers cúbicas × 4 pontos**.
  - O quadro 0 é a folha plana à direita (x de 0 a 1).
  - O quadro 10 é a folha plana à esquerda (x de 0 a −1).
  - No meio, a folha se ergue até cerca de 0,44 da largura e rola por cima da lombada.
- Cada quadro é **reamostrado pelo comprimento do arco** em 101 pontos igualmente espaçados, de modo que o papel não estica. O ajuste é por busca binária, com tolerância de 1e‑5.
- No progresso t ∈ [0, 1], o perfil é a **mistura linear** dos quadros ⌊10t⌋ e ⌊10t⌋ + 1.
- **Normais:** produto vetorial de dois vizinhos (Δu = ±0,02 e Δv = ±0,02). O verso usa a normal invertida e a textura espelhada (`UNI_backFacing`).
- Uma página só (`!e`): a fração ganha + 0,4, ou seja, a virada já começa no quadro 4, com a folha erguida.

## Câmera e luz

- **Projeção ortográfica.** O MVP é a identidade, só ajustada à proporção da tela, sem perspectiva. O "3D" vem do encurtamento em x do perfil e da luz.
- Luz por vértice: `clamp(dot(n, (0.25, 0, 1.5)) * 0.4 + 0.6, 0, 1)`, que multiplica a cor da textura.
- No modo noturno a luz vira brilho: `mix(1, cor, luz)`.
- Sombra: um quad de 0,05 de largura ao lado da borda móvel, com cor preta e alfa de 0,57 caindo para 0. A opacidade é `min(t, 1 − t, …)`.

### Observado no aparelho (06/12/2026)

Capturas da virada de uma página em tela cheia, com o dedo parado no meio do arrasto:

- **Há perspectiva leve.** O que o código estático indicava sobre a câmera não se confirmou na tela:
  - O meio da folha erguida aparece cerca de 8% maior, e a borda solta cerca de 3%.
  - As linhas se abrem em leque.
  - Perto da lombada, o texto fica comprimido na horizontal.
- **A folha quase não escurece.** A frente mantém a cor do papel até a borda.
- **A sombra cai só na página de baixo.** É uma rampa linear de uns 9,5% da largura junto à borda. Ela escurece cerca de 28% no começo da virada e chega a uns 40% quando a borda já andou um quarto da largura.

O Códice usa esses valores em `src/reader/pageCurl.ts`, com `depth = 0.17`.

### Forma da folha no Códice

A forma da folha também segue o Play Livros:

- **Começo:** a borda de fora fica apoiada na página enquanto uma onda baixa se ergue perto da lombada.
- **Meio:** a onda vira um capuz e a borda sobe devagar.
- **Fim:** o capuz se enrola em "C" por cima da lombada.

A forma vem de uma fórmula nossa, sem usar o array do Google:

- **Ângulo da folha:** vai da lombada até a borda, misturando o ângulo "que lidera" (perto da lombada) e o "que segue" (na borda).
- **Pouso:** a parte de fora é puxada para a página, mas vai se nivelando conforme chega perto (`landing`). Assim ela pousa sem vinco.
- **Suavização:** uma média móvel leve arredonda o resto da curva.
- **Ritmo:** a borda anda em ritmo constante (posição 1 − 2t). Isso evita trancos na animação.

Os parâmetros foram ajustados numericamente com três critérios: borda baixa como no Play Livros, altura parecida e curvatura lisa (a maior variação de ângulo entre colunas vizinhas fica abaixo de 1,5°).

Uma tentativa anterior misturava quadros-chave e foi descartada. Ela criava uma linha no meio da página, onde o ângulo mudava de repente.

## Tempo

- Arrastando, a fração segue o dedo (`setTurnState`).
- Ao soltar, a virada termina em **tempo linear**: 400 ms para uma página e 250 ms para duas, proporcional ao que falta.
- Toca `page_turn_start.m4a` no início e `page_turn_end.m4a` no fim, com volume de 0,4.

## Para o Códice

O motor já entrega as páginas como bitmaps RGBA (`PageCache`), então a técnica cabe num `<canvas>` WebGL. Os passos:

1. Uma faixa de 101 × 2 vértices.
2. Os perfis por quadro-chave, reamostrados pelo arco.
3. A mesma luz por normal.
4. A projeção ortográfica.

Os números exatos dos quadros são dados do Google. O mais seguro é desenhar perfis próprios parecidos, em vez de copiar o array.
