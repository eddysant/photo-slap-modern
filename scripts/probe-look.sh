date; ls -l "$1"/*.command 2>&1; xattr -l "$1"/*.command 2>&1; tail -5 "$1/photo-slap.log"
echo "app pid $(cat "$2/pid")"; ps -p "$(cat "$2/pid")" -o pid,etime,command | cut -c1-160
ps -axo pid,ppid,etime,stat,command | grep -i "Terminal\|\.command\|login -\|-bash\|-zsh" | grep -v "grep\|loginwindow\|probe-look" | cut -c1-200
p=$(pgrep -x Terminal); [ -n "$p" ] && sample $p 1 2>/dev/null | sed -n '/Call graph/,/Total number/p' | head -45 | cut -c1-170
screencapture -x /tmp/s.png && sips -s format jpeg -s formatOptions 45 -Z 1000 /tmp/s.png --out /tmp/s.jpg >/dev/null && echo "SHOT x$(date +%H%M%S) $(base64 -i /tmp/s.jpg | tr -d '\n')"
true
