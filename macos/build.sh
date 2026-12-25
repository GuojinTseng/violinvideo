#!/bin/zsh
set -eu
cd "${0:A:h}/.."
mkdir -p macos/build/弦间.app/Contents/MacOS macos/build/弦间.app/Contents/Resources
xcrun swiftc -O -framework AppKit -framework WebKit macos/main.swift -o macos/build/弦间.app/Contents/MacOS/弦间
cp macos/Violin.icns macos/build/弦间.app/Contents/Resources/Violin.icns
cat >macos/build/弦间.app/Contents/Info.plist <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleName</key><string>弦间</string>
<key>CFBundleDisplayName</key><string>弦间</string>
<key>CFBundleIdentifier</key><string>local.violin.xianjian.native</string>
<key>CFBundleExecutable</key><string>弦间</string>
<key>CFBundleIconFile</key><string>Violin</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleShortVersionString</key><string>1.0</string>
<key>CFBundleVersion</key><string>1</string>
<key>NSMicrophoneUsageDescription</key><string>弦间需要麦克风实时显示小提琴的音准。</string>
<key>LSMinimumSystemVersion</key><string>11.0</string>
<key>NSAppTransportSecurity</key><dict><key>NSAllowsLocalNetworking</key><true/></dict>
</dict></plist>
PLIST
codesign --force --deep --sign - macos/build/弦间.app

# 安装到项目根目录供双击启动（根目录 *.app 是构建产物，不入库）
rm -rf 弦间.app
cp -R macos/build/弦间.app 弦间.app

# 旧版 AppleScript 启动器由根目录的 launcher.applescript 编译而来
rm -rf 弦间-旧启动器.app
osacompile -o 弦间-旧启动器.app launcher.applescript
