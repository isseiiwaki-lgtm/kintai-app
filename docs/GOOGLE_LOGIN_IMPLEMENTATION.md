# 勤怠アプリの Google ログイン実装（他案件への移植用）

対象読者：同じ方式の Google ログインを別のアプリに実装する AI・開発者。
2026-12-04 時点の勤怠アプリのコードから書き起こした。古い `docs/google-login-setup.md` は試作版（script.js 版）の手順で、いまの実装とは違うため参照しない。

---

## 1. 方式の要点（ここだけ読めば方針が分かる）

- **社内にGoogle Workspace はない前提。** 社員の会社メール（@iwaki-i.com）は Google アカウントになっていないことがある。
- **Google アカウントは何でもよい**（個人の Gmail でも、会社メールで作った Google アカウントでも）。Google は「本人確認の入口」としてだけ使う。
- **ログインできる人はアプリ側の社員マスタで決める。** 管理者が社員（User）を事前登録し、会社メール（companyEmail）を入れておく。
- **社員と Google アカウントの紐づけは2経路：**
  1. **自動紐づけ**：Google のメールが、社員のログイン用メール（email）または会社メール（companyEmail）と同じ → 初回ログインでそのまま紐づく
  2. **手動紐づけ（/link 画面）**：メールが違う（個人の Gmail など）→ 本人が /link 画面で会社メールを入力し、確認して紐づける
- 紐づけた後は Google の固有ID（`sub` = `Account.providerAccountId`）でログインを判定する。メールアドレスでは判定しない。
- **Google ドメイン（hd）での制限はしていない。** 社員マスタに無い人は紐づけ画面より先へ進めないので、それが実質の制限になっている。

## 2. 技術構成

| 項目 | 内容 |
|---|---|
| フレームワーク | Next.js 16（App Router） |
| 認証ライブラリ | next-auth v5（Auth.js, `^5.0.0-beta.31`） |
| アダプタ | `@auth/prisma-adapter`（一部メソッドを上書き） |
| DB | PostgreSQL + Prisma 7 |
| セッション | JWT（`session: { strategy: "jwt" }`）。Session テーブルは使っていない |
| 環境変数 | `AUTH_SECRET` `AUTH_GOOGLE_ID` `AUTH_GOOGLE_SECRET` `AUTH_URL` |
| Google 側の取得スコープ | 既定（openid / email / profile）のみ。Google API は呼ばない |

## 3. ファイル構成

| ファイル | 役割 |
|---|---|
| `auth.config.ts` | Edge 互換の設定（Prisma なし）。Google プロバイダ、`/login` ページ指定、`authorized` コールバック。middleware が使う |
| `auth.ts` | 本体。カスタムアダプタ・`signIn` / `jwt` / `session` コールバック |
| `middleware.ts` | 未ログインを `/login` へ。`api/auth` `login` `link` は除外 |
| `app/api/auth/[...nextauth]/route.ts` | NextAuth のハンドラ |
| `app/login/page.tsx` | ログインボタン（server action で `signIn("google", { redirectTo: "/" })`）と `?error=` の表示 |
| `app/link/LinkContent.tsx` / `app/link/actions.ts` | 手動紐づけ画面と、その server action |
| `lib/link-state.ts` | /link に渡す state の HMAC 署名と検証（有効期限15分） |
| `lib/google-link-guard.ts` | 自動紐づけの見張り（Google の本人確認済みメール＝社員のメールか） |

## 4. データモデル（必要な列だけ）

```prisma
model User {
  id           String    @id @default(cuid())
  name         String?
  email        String    @unique   // ログイン用メール。未紐づけの仮ユーザーは "__pending__<Googleメール>"
  image        String?             // Google のプロフィール画像URL
  role         Role      @default(EMPLOYEE)
  companyEmail String?   @unique   // 会社メール（管理者が登録・紐づけのキー）
  linkedAt     DateTime?           // Google を紐づけた日時
  isActive     Boolean   @default(true)
  accounts     Account[]
  // …業務用の列
}

model Account {   // NextAuth 標準。保存するのは userId / type / provider / providerAccountId の4つだけ
  id                String @id @default(cuid())
  userId            String
  type              String
  provider          String   // "google"
  providerAccountId String   // Google の sub（不変の固有ID）
  // refresh_token 等の列はあるが保存しない
  user User @relation(fields: [userId], references: [id], onDelete: Cascade)
  @@unique([provider, providerAccountId])
}
```

## 5. ログインの流れ

`auth.ts` の `signIn` コールバックで、次の順に判定する。

1. **`__pending__<Googleメール>` の仮ユーザーがいる** → 署名付き state を作り `/link?state=...` へ
2. **この Google（provider + sub）の Account がもうある** → ログイン成功
3. **Google のメールが User.email か User.companyEmail と一致** → ログイン成功（このあと NextAuth が Account を作る＝自動紐づけ）
4. **どれでもない（完全に未登録）** → 署名付き state を作り `/link?state=...` へ

### 自動紐づけ（経路1）の仕組み

- `auth.config.ts` で `Google({ allowDangerousEmailAccountLinking: true })`。メールが一致する既存 User に Account を作らせるための設定。
- アダプタの `getUserByEmail` を上書きし、`email` と `companyEmail` の両方で探す。
- アダプタの `linkAccount` を上書きし、紐づける直前に `id_token` から **email_verified = true のメール** を取り出して、対象社員の email / companyEmail と一致するか確かめる。違えば例外で止める。
  - 理由：NextAuth は「ログインしたままのブラウザで別の Google アカウントでログインする」と、その Google を今ログイン中の人に紐づけてしまう。それを防ぐ。
- `linkAccount` で保存するのは4項目だけ（アクセストークン等は持たない）。

### 手動紐づけ（経路2・/link）の仕組み

1. `signIn` が state（`pendingUserId` `googleEmail` `providerAccountId` `name` `image` + 発行時刻）を作る。形式は `base64url(JSON).base64url(HMAC-SHA256)`、鍵は `AUTH_SECRET`、有効期限15分。
   - 注意：中身は**暗号化ではなく署名だけ**。URL を見れば Google のメールが読める。
2. /link 画面で本人が会社メールを入力 → `actionFindByCompanyEmail` で社員を探し、氏名・部署を表示して確認させる（既に Google 紐づけ済みの社員は出さない）。
3. 確定 → `actionLinkAccount` が state を検証し、その社員に `Account`（provider=google, sub）を作る。`companyEmail` `image` `linkedAt` を更新。
4. 本人はもう一度ログインする（今度は判定2で通る）。

### セッション

- `jwt` コールバックで `role` をトークンに載せ、`session` コールバックで `session.user.role` と `session.user.id`（= token.sub = User.id）を渡す。

## 6. Google Cloud 側の設定

- OAuth クライアント：種類は「ウェブアプリケーション」
- 承認済みのリダイレクト URI：`https://<本番ドメイン>/api/auth/callback/google`（開発用に `http://localhost:3000/api/auth/callback/google`）
- 同意画面のユーザーの種類は **「外部」**（「内部」は Google Workspace の組織内ユーザー専用。会社メールが Google アカウントになっていない人がいる以上、使えない）。
- **「テスト中」のままだと、テストユーザーに登録した Google アカウントしかログインできない。** 個人 Gmail を含め誰でもログインさせるなら「本番環境」に公開する（openid / email / profile だけなら Google の審査は不要）。
- 勤怠アプリの Google Cloud プロジェクトの所有者・公開状態はコードからは分からない。熊谷さんに確認すること。

## 7. 初回の紐づけ（/link 画面）の弱点と、運用で守っていること【必読】

### 弱点
/
/link 画面は会社メールを入力させるだけで、**そのメールの持ち主かどうかを確かめていない**（確認コードを送るなどをしていない）。そのため次のことが起きうる。

1. **なりすまし**：Google アカウントさえあれば誰でも、まだ紐づけていない社員の会社メールを入力して、その社員として紐づけられる。紐づけた後は、その社員として打刻・申請・承認ができる。
2. **社員情報の聞き出し**：会社メールを入力すると氏名・部署が表示される。メールを順に試せば誰が社員かを確かめられる。回数の制限もない。
3. **先に紐づけたもの勝ち**：本人より先に別の人が紐づけると、本人は「紐づけ済み」で弾かれる。気づくのは本人が初めてログインしようとしたとき。

勤怠アプリでも、紐づけ済みの社員は検索・紐づけの対象から外している。**弱点が残っているのは「社員を登録してから、本人が紐づけるまで」の間だけ**。

### 勤怠アプリで問題にしていない理由（＝運用で守っている）

社内の少人数で、**管理者が社員を登録したら、すぐ本人にログインして紐づけてもらう**運用にしているから。仕組みで防いでいるわけではない。危ないのは「登録済みだが未紐づけ」の社員がいる間だけで、その時間を短くしている。

### この方式を移植するときに守ること

- **この弱点を、実装担当者・管理者・依頼者が知っている状態にする。** 知らないまま「社員を登録して準備だけ済ませ、紐づけは翌週」のように**未紐づけの状態を長く放置するのがいちばん危ない**。
- 仕組みで防がない場合は、次の運用を必ず守る。
  - 社員の登録と本人の紐づけを同じ日に、できれば同じ場で済ませる（登録したら、その場で本人にログインしてもらう）
  - 紐づけが済んだら、管理画面で全員が紐づいたことを確かめる
  - 紐づけに来られない人は、来られる日まで登録しない（または無効にしておく）
- 依頼者には、上の弱点と運用の条件を**実装前に伝え**、仕組みで防ぐか運用で守るかを決めてもらう。黙って運用任せにしない。

### 仕組みで防ぐ方法（効果が大きい順）

1. 会社メールに確認コード（またはリンク）を送り、それを入力して初めて紐づける
2. 紐づけを管理者の承認制にする（本人が申請 → 管理者が確認して確定）
3. 氏名・部署を見せる前に確認コードを求め、試せる回数も制限する

## 8. 移植するときに直したほうがよい点（勤怠アプリのその他の弱点）

- **紐づけた Google のメールを保存していない。** 経路2で紐づけると User.email は事前登録時のまま（会社メール等）になり、どの Google アカウント（例：個人 Gmail）で入っているかが DB に残らない。Account には sub しか無く、sub からメールは引けない。
  → 新しいアプリでは **`googleEmail` 列を作り、ログインのたびに `profile.email` で更新する**ことを勧める。
- `docs/google-login-setup.md` は古い。参照しない。
- 経路2の「パターンA」（仮ユーザーを昇格させる旧フロー）は、NextAuth v5 が `signIn` → `createUser` の順に呼ぶため実際はほぼ通らない。新規実装ではパターンB（既存社員に Account を作る）だけでよい。
