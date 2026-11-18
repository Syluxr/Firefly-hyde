<img src="./images/1131.png" width="350" height="500" alt="Blog" align=right />

<div align="center">

# 내 블로그

> Astro로 만든 개인 사이트

</div>

---

## 소개

[Astro](https://astro.build)로 구축한 정적 개인 블로그입니다. 테마는 오픈소스 프로젝트 [Firefly](https://github.com/CuteLeaf/Firefly)([Fuwari](https://github.com/saicaca/fuwari)의 파생)를 사용합니다.

게시글, 일상, 갤러리 콘텐츠는 모두 직접 작성했거나 허가를 받은 것입니다. 테마의 라이선스는 [LICENSE](../LICENSE)를 참고하세요.

## 로컬 개발

Node.js >= 22 와 pnpm 이 필요합니다.

```bash
pnpm install   # 의존성 설치
pnpm dev       # 개발 서버 (기본 http://localhost:4321)
pnpm check     # 타입 및 콘텐츠 검사
pnpm build     # 프로덕션 빌드 (dist/ 출력)
pnpm preview   # 프로덕션 빌드 미리보기
```

> `preinstall` 스크립트로 pnpm 사용이 강제됩니다. npm / yarn 을 사용하지 마세요.

## 설정

사이트 설정은 `src/config/` 에 있으며 `src/config/index.ts` 에서 일괄 내보냅니다. 처음 사용할 때는 최소한 다음을 수정하세요:

- `siteConfig.ts` — 사이트 이름, 도메인, 설명, 키워드, 기능 스위치
- `profileConfig.ts` — 아바타, 이름, 소개, SNS 링크
- `navBarConfig.ts` — 내비게이션 메뉴
- `friendsConfig.ts` — 상호 링크
- `commentConfig.ts` — 댓글 시스템 (서비스는 직접 준비)
- `analyticsConfig.ts` — 방문 통계 (서비스는 직접 준비)

`your-domain.com`, `your-username`, `your@email.com` 같은 값은 자리표시자입니다. 본인 정보로 바꿔 주세요.

## 배포

빌드 결과물은 순수 정적 파일(`dist/`)이며, Cloudflare Pages, Vercel, Netlify, 오브젝트 스토리지 등 어떤 정적 호스팅에도 배포할 수 있습니다.

## 크레딧

테마는 오픈소스 프로젝트 **Firefly** 에서 가져왔습니다. 제작자와 모든 기여자에게 감사드립니다:

- [Firefly](https://github.com/CuteLeaf/Firefly) — MIT License
- [Fuwari](https://github.com/saicaca/fuwari) — Firefly 의 상위 프로젝트

전체 라이선스는 [LICENSE](../LICENSE)를 참고하세요.

## 라이선스

이 저장소의 코드는 [MIT License](../LICENSE)를 따릅니다. 게시글 등 콘텐츠의 저작권은 본인에게 있으며, 무단 전재를 금합니다.
