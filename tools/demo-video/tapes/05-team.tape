Output clips/05-team.mp4
Set FontSize 16
Set Width 1280
Set Height 720
Set Theme "Catppuccin Mocha"
Set TypingSpeed 35ms
Set Padding 16
Set Framerate 30
Set Shell "bash"
Set WindowBar Colorful
Set FontSize 18

Hide
Type "export HOME=/tmp/opencastle-demo/home PATH=/tmp/opencastle-demo/bin:$PATH PS1='$ ' && cd /tmp/opencastle-demo/acme-shop && clear"
Enter
Sleep 600ms
Type "git checkout -qb lessons && git add -A && git commit -qm 'Add OpenCastle' && git checkout -q main && git merge -q lessons && git push -q origin main && clear"
Enter
Sleep 2500ms
Show

Sleep 500ms
Type "# The pull request is merged."
Enter
Sleep 1500ms
Type "npx opencastle scan"
Enter
Sleep 7000ms
Type "clear && cat .cursor/rules/opencastle-lessons.mdc"
Enter
Sleep 4893ms
