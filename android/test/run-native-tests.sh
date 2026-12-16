#!/bin/zsh
# Runs the plain-JVM unit tests for Android-independent Kotlin code (no Gradle needed).
set -e

PROJECT_DIR="${0:A:h:h:h}"
MAIN_JAVA="$PROJECT_DIR/android/app/src/main/java/com/minimal/moodtracker"
JAVA_HOME="${JAVA_HOME:-/Applications/Android Studio.app/Contents/jbr/Contents/Home}"
KOTLIN_HOME="${KOTLIN_HOME:-/Applications/Android Studio.app/Contents/plugins/Kotlin/kotlinc}"
OUT_DIR="$PROJECT_DIR/android/build/native-tests"

rm -rf "$OUT_DIR"
mkdir -p "$OUT_DIR"

"$JAVA_HOME/bin/java" -cp "$KOTLIN_HOME/lib/kotlin-preloader.jar" \
  org.jetbrains.kotlin.preloading.Preloader \
  -cp "$KOTLIN_HOME/lib/kotlin-compiler.jar" \
  org.jetbrains.kotlin.cli.jvm.K2JVMCompiler \
  -jvm-target 17 \
  -cp "$KOTLIN_HOME/lib/kotlin-stdlib.jar" \
  -d "$OUT_DIR" \
  "$MAIN_JAVA/RoutineReminderPlan.kt" \
  "$PROJECT_DIR/android/test/RoutineReminderPlanTest.kt"

"$JAVA_HOME/bin/java" -cp "$OUT_DIR:$KOTLIN_HOME/lib/kotlin-stdlib.jar" \
  com.minimal.moodtracker.RoutineReminderPlanTestKt
