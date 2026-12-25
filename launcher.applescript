set baseDir to POSIX path of (path to me)
do shell script "cd " & quoted form of baseDir & " && cd .. && /bin/zsh ./launch.sh"
