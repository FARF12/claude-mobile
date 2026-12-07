# Claude Mobile

Личный аналог Claude Desktop для Android: чаты, агент с инструментами и запросами разрешений, меню для токена, консоль.
Внутри работает **официальный Claude Code**. Приложение само в API не ходит, поэтому токен подписки используется так, как задумано, — только Claude Code.

Termux не нужен: Linux встроен в приложение.

```
┌──────────────────────── Claude Mobile (один APK) ─────────────────────────┐
│ MainActivity (WebView) ── http://127.0.0.1:8765 ──┐                       │
│                                                   ▼                       │
│ BridgeService ─ proot (из Termux, в jniLibs) ─ Ubuntu 24.04 (rootfs)      │
│   │                                              node server.js (мост)    │
│   │                                                 │ spawn               │
│   │                                                 ▼                     │
│   │                                              claude -p stream-json    │
│   │                                                 │ MCP android/approve │
│   └─ AndroidApi 127.0.0.1:8766 ◄────────────────────┘ (сведения, приложения,│
│      (Java: shell, info, apps, open, notify, clipboard…)  ссылки, буфер)   │
└────────────────────────────────────────────────────────────────────────────┘
```

Почему так: с версии 2.1.113 Claude Code — glibc-бинарник, а Android — bionic. Поэтому Claude Code живёт в Ubuntu под proot. Пакеты Termux целиком встроить нельзя (они собраны под путь `/data/data/com.termux`), а proot — можно: он лежит в `jniLibs` как `libproot.so`.

## Первый запуск

1. Поставить `ClaudeMobile.apk` (arm64 или x86_64, Android 7+).
2. Открыть — начнётся установка: скачивается официальный Ubuntu base 24.04 с cdimage.ubuntu.com (сверяется SHA256), распаковывается, ставятся node, git, python, ripgrep, затем официальный Claude Code (`claude.ai/install.sh`). Нужно ~1 ГБ и 5–15 минут, идёт в фоне с уведомлением.
3. Дать доступ к файлам и снять ограничения батареи (кнопки на экране установки).
4. В приложении: меню слева → «Токен» → токен из `claude setup-token` (выполняется на ПК, где уже есть вход по подписке).

## Папки

- `android/` — APK на Java без библиотек.
  - `Env` — запуск команд в Ubuntu через proot (как proot-distro: bind /dev /proc /sys, поддельные файлы /proc, /sdcard).
  - `Installer` + `TarGz` — установка с маркерами шагов (продолжает после обрыва).
  - `BridgeService` — foreground-служба: установка, мост, перезапуск при падении, wake lock.
  - `AndroidApi` — «руки» агента на телефоне, доступ по токену из переменной окружения.
  - `assets/setup.html` — экран установки; `jniLibs/` — proot 5.1.107.104, loader, libtalloc, libandroid-shmem из репозитория Termux.
- `bridge/` — мост на Node без зависимостей (интерфейс, чаты, запуск claude, MCP-сервер, консоль) и скилл `android` (`skill/SKILL.md`).
  - `dev/mock-claude.js`, `dev/embedded-test.js` — отладка на ПК без входа в Claude и без телефона.
  - `setup.sh`, `run-claude.sh`, `inner.sh` — старая схема с отдельным Termux, в APK не входят.

## Сборка

JDK 17 и Android SDK (platform 34, build-tools 34), `local.properties` с `sdk.dir`:
```
gradlew assembleRelease
```
APK подписан отладочным ключом — только для себя. `targetSdk 28` намеренно: на 29+ Android запрещает запускать программы из папки приложения, а proot запускает бинарники Ubuntu именно оттуда (так же сделано в Termux с F-Droid). Google Play такое не примет, при установке может предупредить Play Protect.

## Google: Antigravity CLI

Второй движок — официальный Antigravity CLI (`agy`) от Google. Только через него по подписке Google AI Pro / Ultra доступны Gemini 4 Neon, Carbon, Hydrogen и Orchestrator: в Gemini CLI их нет. Модель выбирают в списке моделей, а подключают в меню «Токен» → вкладка Google:

1. «Установить Antigravity CLI». Скрипт `bridge/install-agy.sh` берёт манифест с официального сервера обновлений Antigravity, скачивает архив под arm64/amd64 (glibc или musl), сверяет SHA-512 и ставит бинарник в `/usr/local/bin/agy`. Автообновление самого agy выключено (`AGY_CLI_DISABLE_AUTO_UPDATE`); кнопка «Обновить» запускает установку заново.
2. «Войти через Google». Мост запускает `agy` в псевдотерминале (`script`) с переменными SSH-сессии, чтобы agy выбрал вход по ссылке и коду, а не открывал браузер. Мост сам выбирает пункт «Google OAuth», показывает ссылку и передаёт код со страницы Google. Если код не подошёл, мост показывает ошибку agy и берёт новую ссылку. Если agy покажет незнакомый экран, приложение выводит этот экран и кнопки клавиш.

Связки ключей (D-Bus) под proot нет, поэтому agy хранит вход в файле в `~/.gemini`. MCP-сервер моста (`android`, `android_shell`) прописывается в `~/.gemini/config/mcp_config.json`. Чаты идут через `agy --output-format stream-json --print=…`, продолжение чата — через `--conversation`.

Разрешения: в режиме `-p` agy сам не спрашивает, а молча отказывает. Поэтому вызовы `android_shell` проходят через мост и показывают обычную карточку разрешения. Режимы приложения переводятся в режимы agy: «Без вопросов» → `--dangerously-skip-permissions`, «Правки без вопросов» → `--mode accept-edits`, «Авто» → `--mode auto`, «План» → `--mode plan`. У agy нет `/compact`.

Старый Gemini CLI (`bridge/install-gemini.sh`) остался запасным вариантом для ключа Gemini API без подписки: он в той же вкладке, в свёрнутом блоке.

## Отладка на ПК

```
node bridge/dev/embedded-test.js <временная папка>
```
Поднимает имитатор Android API и мост во встроенном режиме на `127.0.0.1:8799` (ключ — `ab`×24), claude заменён имитатором.

## Ограничения и грабли

- Не проверено на реальном устройстве: proot из Termux в чужом приложении, Claude Code (Bun) под proot на конкретном ядре. Bun хочет ядро 5.1+, на старых эмуляторах может не завестись.
- Android 12+ убивает «фантомные» процессы приложений (лимит 32 на всю систему). Мост и claude — именно такие процессы.
- Claude Code под proot заметно медленнее, чем на ПК.
- `/sdcard` в Ubuntu появляется только после выдачи доступа к файлам (мост перезапускается сам).
- Чаты и токен лежат в `rootfs/root/.claude-mobile`: «Переустановить» их удаляет.
