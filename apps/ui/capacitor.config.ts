const config = {
  appId: 'dev.myagent.console',
  appName: '抠抠 · Coco',
  webDir: 'dist',
  plugins: {
    SplashScreen: { backgroundColor: '#FAF6F0', showSpinner: false },
    StatusBar: { overlaysWebView: false, style: 'LIGHT', backgroundColor: '#FAF6F0' },
  },
  server: {
    androidScheme: 'https',
  },
};

export default config;
