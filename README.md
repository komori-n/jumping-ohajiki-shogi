# ジャンプ台おはじき将棋

![ジャンプ台おはじき将棋](docs/banner.jpg)

将棋盤をジャンプ台にして駒を弾き合う 3D ブラウザゲームです。CPU 対戦と、1 つの画面での 2 人対戦ができます。
サーバーは不要で、GitHub Pages 上で動作します。

ジャンプは画面の中だけで!

## 開発

Node.js 24 で動作を確認しています。

```sh
npm ci
npm run dev        # 開発サーバー
npm test           # ルール・物理・CPU のテスト
npm run build      # dist/ に静的ファイルを出力
npm run preview    # ビルド結果の確認
```

### 構成

| パス | 内容 |
| --- | --- |
| `src/world/layout.ts` | 盤・駒台の寸法と座標系（描画・物理・CPU で共有） |
| `src/world/physics.ts` | Rapier による物理ワールド |
| `src/game/rules.ts` | 勝敗判定 |
| `src/game/controller.ts` | ターン進行と演出の制御 |
| `src/game/predict.ts` | 予測軌道（駒 1 つだけの物理シミュレーション、踏み切りまで） |
| `src/ai/` | CPU の思考（Web Worker 上で候補ショットを先読み） |
| `src/fx/` | パーティクル、効果音、カメラ、ポップアップ |

- 描画は three.js、物理は Rapier（`@dimforge/rapier3d-compat`）を使います。
- 盤・駒・駒台のモデル、木目や文字のテクスチャ、効果音は、すべてコードで生成しています。

## デプロイ

`main` への push で `.github/workflows/deploy.yml` が実行され、GitHub Pages へ公開されます。
初回は、リポジトリの Settings > Pages で Source に「GitHub Actions」を選んでください。
SNS のカード表示（OGP）用の画像 `public/og.jpg` の URL は、ワークフローが Pages の公開 URL を環境変数 `SITE_URL` に渡して絶対 URL にします。

## ライセンス

Apache License 2.0 です。詳細は `LICENSE` を参照してください。
同梱する第三者ソフトウェアとフォントのライセンスは `NOTICE` と `public/licenses/` にあります。
