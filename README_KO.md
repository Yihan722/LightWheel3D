# LightWheel 3D — Android용 GLB / FBX / OBJ 뷰어

## v1.5 — 넓은 볼살 당기기 보정

- 중앙 한 점에서 변위가 최고이고 나머지가 바로 감쇠하던 기존 방식은 뾰족하게 꼬집히는 모양이 될 수 있었습니다.
- 접촉 중심 반경 42% 안쪽은 **같은 양만큼 이동하는 넓은 면적**으로 취급하고, 남은 바깥 영역에서만 5차 스무더스텝으로 변화량을 줄입니다.
- 기본 선택 반경을 28% → 38%로 확대해 전체적으로 둥근 살덩이처럼 끌려오도록 변경했습니다.
- 연장 거리 상한을 반경의 95% → 72%로 낮춰 과도한 돌출을 억제합니다.
- 완전한 피부·피하지방·근육의 체적 보존이나 해부학적 리깅을 시뮬레이션하는 것은 아닙니다. 정점이 적거나 얼굴 요소가 여러 메시로 나뉜 모델에서는 결과가 다를 수 있습니다.

## v1.4 — 탄성 표면 당기기

- 시점 탭에서 **탄성 잡아당기기**를 켜면 모델 표면을 누른 뒤 끌 수 있습니다.
- 선택한 면 하나만 분리하지 않고, 주변 반경 내의 여러 메시 표면 정점을 매끄러운 감쇠 곡선으로 함께 변형합니다.
- 놓으면 스프링 감쇠로 돌아오고, 마지막에는 변형에 사용했던 복제 지오메트리를 폐기하여 원본 형태를 정확히 복구합니다.
- **당기는 범위**와 **탄성 변형 강도**를 조절합니다.
- 끄면 기존 한 손가락 회전·두 손가락 팬/줌 모드로 돌아갑니다.
- 임시 시각적 탄성 변형이며 원본 GLB/FBX/OBJ 파일, 애니메이션 리깅·스킨 할당·오브젝트 분리 상태를 저장하거나 수정하지 않습니다.
- 매우 고밀도 모델은 모바일 반응성 보호를 위해 사용을 제한하며, 극저폴리 모델은 충분한 정점이 없어 변형이 거칠 수 있습니다.
- 모델 내부 반대편 면을 잡아당기는 부작용은 표면 방향·깊이 조건으로 완화하되, 정교한 물리·충돌·측지 거리 기반 시뮬레이터는 아닙니다.
- Android 실기기상의 성능 및 변형 품질은 별도 확인이 필요합니다.


## v1.2 — 모델 목록 미리보기 (2026-11-30)

- 모델을 열면 현재 렌더링 장면을 작은 JPEG로 저장하고, 최근 모델 목록에 썸네일로 표시합니다.
- 미리보기는 모델별로 앱의 내부 저장소에 보관되며 앱을 다시 실행해도 유지됩니다.
- 목록의 썸네일을 누르면 해당 모델을 열며, 경로가 없어진 파일은 재연결 화면을 엽니다.
- 모델을 다시 열면 미리보기가 갱신됩니다. 이전에 한 번도 열지 않은 모델은 처음 열 때 썸네일이 생성됩니다.
- 모델 원본은 변경하지 않습니다. 목록에서 항목을 삭제하면 대응하는 썸네일도 삭제합니다.
- APK 자동 빌드: GitHub Actions → Build LightWheel3D APK → Artifacts.
- **설치 주의:** 이전 APK는 디버그 서명키가 매번 달라질 수 있었습니다. v1.1까지의 APK에는 v1.2를 바로 덮어씌울 수 없을 수 있습니다. 기존 앱 삭제 시 최근 목록이 지워질 수 있으므로 삭제 전 확인하세요. v1.2부터의 자동 빌드에는 캐시한 서명키를 사용합니다.

## 최초 프로젝트 설명 (2026-11-28)

**Android Studio 프로젝트 소스**입니다. 이 ZIP 자체가 APK는 아닙니다.
이 실행 환경에는 Android SDK/Android Gradle 플러그인과 배포본 다운로드 네트워크가 없어 **완전한 APK 빌드와 실기기 실행을 확인하지 못했습니다.**

앞서 발생한 세 번째 오류는 Java 21(class 65)로 만든 별도 Gradle 실행기 JAR를 Java 19(class 최대 63)에서 실행한 버전 충돌입니다. **이번에는 실행기를 `javac --release 17`로 다시 컴파일했습니다.** 실제 JAR 내부 클래스 버전이 `61(Java 17)`임을 검사했고 Java 21에서 실행기 위임까지 테스트했습니다. Java 19에서도 클래스 버전 61을 실행할 수 있습니다.

- Gradle: 8.10.2 / Android Gradle Plugin: 8.7.3
- 지원 빌드 JDK: **17~23** (사용자 PC에 설치된 **JDK 19도 가능**); Java 25는 제외.
- SDK: Android SDK Platform 35 및 Build Tools 필요
- Android 앱 최소 버전: Android 8.0(API 26)
- Three.js 0.160.1, 내장 WebView 렌더러

## APK 빌드 방법 (Windows)

1. 이 ZIP의 `LightWheel3D` 폴더를 통째로 압축 해제합니다. 이전 버전의 폴더에 덮어쓰지 마세요.
2. Android Studio가 설치되어 있고, Android SDK Platform 35를 SDK Manager에서 설치했는지 확인합니다.
3. `LightWheel3D/build-apk.bat`을 실행합니다. Java 25가 설정되어 있어도 스크립트는 17~23 중 설치된 JDK를 자동으로 선택합니다. Java 19만 있어도 빌드할 수 있습니다.
4. 성공하면 `LightWheel3D/app/build/outputs/apk/debug/app-debug.apk`에 debug APK가 생성됩니다.

처음 빌드할 때는 **인터넷 연결이 필요**합니다. Gradle 배포본, Android Gradle Plugin, Three.js 모듈(빌드 시 앱 내부로 복사)을 다운로드합니다. 정상 빌드 후 앱 자체는 CDN 연결 없이 구동되도록 설계되었습니다.

### 수동으로 JDK를 지정하고 싶다면

```bat
set "LIGHTWHEEL_JDK_HOME=C:\Program Files\Java\jdk-19"
build-apk.bat
```

Android Studio에서 빌드할 수도 있습니다. `File > Open`에서 `LightWheel3D` 폴더를 열고 프로젝트 Gradle JDK를 17~23 중 설치된 버전으로 선택한 뒤 `Build APK(s)`를 실행합니다.

## 기능

- GLB, FBX, OBJ 모델 로딩 및 조명에 반응하는 표면/텍스처 표시
- 카메라 회전·이동·확대·축소, FOV(15~110°), POV 고도(-85~+85°)
- 우측 상단 **원형 광원 휠**: 바깥 원은 방위각, 중앙 세로 슬라이더는 고도각
- 광원 색상, 직사광·환경광 강도, 그림자 설정
- 사용자 크기 조절 가능/최소화 가능 제어 패널과 4개 탭(시점·조명·목록·정보)
- Android Storage Access Framework의 content URI 및 **지속적 읽기 권한 보존**으로 최근 모델 한 번 탭해 열기
- 경로 접근 불가 시 목록에 `경로 소실` 및 알림, 같은 목록 항목에서 `재연결`
- OBJ/FBX가 참조하는 보조 MTL/텍스처 폴더를 별도로 연결할 수 있음
- 조명 적용 여부 비교용 테스트 메시, 화면 저장

## 뷰어 제약

- 외부 텍스처가 있는 FBX/OBJ는 보조 파일 폴더를 연결해야 할 수 있습니다.
- Draco·meshopt 압축 GLB, 일부 비표준 FBX, 특수 텍스처는 지원하지 않습니다.
- 파일이 삭제·이동되거나 접근권한이 취소되면 자동 추적은 불가능하며 `재연결`해야 합니다.
- 네트워크 기반 문서 공급자의 파일은 오프라인에서 열리지 않을 수 있습니다.
- GLB 내장 텍스처는 별도 폴더 연결이 필요하지 않습니다.

## 이번 패키지에 적용된 검증

- `gradle-wrapper.jar`의 `GradleWrapperMain.class` 실제 바이트코드: **major version 61** (Java 17)
- JDK 21에서 실행기 프로세스 위임 및 인자 전달 시험: 통과
- JAR ZIP 무결성 검사: 통과
- `app.js` ES 모듈 문법 검사: 통과
- 배치 스크립트의 Windows CRLF 줄바꿈: 확인
- **완성 APK 빌드/Android 기기 실행: 환경 제한으로 미검증**

## 소스 파일

- `app/src/main/java/com/wapaper/lightwheel/MainActivity.java`: SAF 파일/목록·지속권한·상대 텍스처 경로·WebView
- `app/src/main/assets/index.html`: UI
- `app/src/main/assets/app.js`: Three.js 뷰어
- `app/build.gradle`: Three.js 빌드 시 번들링
- `tools/build-apk.ps1`: Windows 빌드용 JDK 탐색
- `gradle/wrapper/gradle-wrapper.jar`: Java 17 대상으로 컴파일된 경량 Gradle 부트스트랩(공식 Gradle 배포본을 받아 실행)
- `tools/GradleWrapperMain.java`: 경량 부트스트랩 소스

Three.js는 MIT 라이선스이며 빌드 시 `LICENSE-THREE.txt`를 함께 포함합니다.
