// Docker has already resolved symlinks and bind aliases when the helper starts.
// mountinfo paths are kernel-escaped, so spaces/newlines never split these fields.
export const checkArchiveMounts = `awk '
  function contains(root, child) {
    return root == "/" || root == child || index(child, root "/") == 1
  }
  $5 == "/src" || index($5, "/src/") == 1 { src[$1] = $4; sd[$1] = $3; if ($5 == "/src") sawSrc++ }
  $5 == "/backup" || index($5, "/backup/") == 1 { dst[$1] = $4; dd[$1] = $3; if ($5 == "/backup") sawDst++ }
  END {
    if (sawSrc != 1 || sawDst != 1) exit 81
    for (i in src) for (j in dst)
      if (sd[i] == dd[j] && (contains(src[i], dst[j]) || contains(dst[j], src[i]))) exit 80
  }' /proc/self/mountinfo || { code=$?; [ "$code" = 80 ] && exit 80; exit 81; }`;

// The directory lock serializes writers sharing this destination. The file size
// limit in BusyBox ash uses 512-byte blocks and also applies to tar's gzip child.
export const limitArchiveSize = `exec 9</backup
flock -x 9
available=$(df -Pk /backup | awk 'NR==2 && $4 ~ /^[0-9]+$/ { print $4 }')
[ -n "$available" ] || exit 81
[ "$available" -gt 262144 ] || exit 82
archive_blocks=$(( (available - 262144) * 2 ))
write_archive() (
  ulimit -c 0 && ulimit -f "$archive_blocks" || exit 81
  tar czf "$@" || exit $?
  [ "$(stat -c %s "$1")" -lt "$(( archive_blocks * 512 ))" ] || exit 82
)`;

export function checkArchiveExit(exitCode) {
  const messages = {
    80: '备份目录与目标卷重叠。请将归档保存在独立卷或卷外目录。旧备份可以下载到卷外后离线恢复。',
    81: '无法核实归档挂载或可用空间，操作已停止。',
    82: '备份目录空间不足，写入归档需保留至少 256 MiB 可用空间。',
    83: '目标卷仍含旧版卷备份。请先将旧归档和中断文件移至卷外并核实恢复点，再执行恢复。',
  };
  if (messages[exitCode]) throw Object.assign(new Error(messages[exitCode]), { statusCode: exitCode === 82 ? 507 : 409 });
}
