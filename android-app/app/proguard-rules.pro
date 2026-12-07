# Keep Android WebView JavaScript interfaces if added in future
-keepclassmembers class * {
    @android.webkit.JavascriptInterface <methods>;
}
