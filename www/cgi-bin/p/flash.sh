#!/bin/sh
# How big is the camera's flash?
#
# Sourced, never executed, for the reason p/majestic.sh gives. Two callers ask
# and must not answer differently: update_caminfo in p/common.cgi, which the
# Dashboard's Storage card prints, and /usr/sbin/openwall, which uploads the
# figure to openipc.org.
#
# Both used to add up the size of every partition. That is the chip only when
# the partitions tile it end to end, and mtdparts is free to define ones that
# overlap -- a `size@offset` span over kernel and rootfs, a whole-chip "all" --
# which then count twice. A 16 MB gk7205v500 was reported as 29 MB (#642).
#
# A chip is as big as the furthest partition end on it, so that is what this
# measures, per chip, and adds the chips. The kernel gives each partition's
# offset in sysfs, and an entry without one beside partitions that have it is
# a whole chip (a partitioned master), so it starts at 0. The 3.x kernels some
# boards still run give no offsets at all, and a chip whose sysfs entry links
# no device cannot be told from its neighbour; both are rebuilt from the
# mtdparts= the kernel itself parsed the layout from.
#
# On the split NOR layout the kernel makes partitions mtdparts= does not list:
# "firmware" is cut into kernel, rootfs and rootfs_data, which are numbered
# after it and lie inside it. With no offsets that leaves the sum, which counts
# what is inside "firmware" once: a 16 MB GM8135 was reported as 31.625 MB
# (#835). From 5.10 on such a partition links the one it lies in as its device,
# not the chip, and is left out for that.

# flash_bytes [sysroot]   total flash in bytes, or nothing when there is none
#
# sysroot prefixes /sys and /proc, for tests/flash-size.test.js.
flash_bytes() {
	local root="$1" d n off chip
	# Every mtdN there is, in number order -- not mtd0 upward until the first
	# gap, which a device removed at runtime leaves -- and not the mtdNro twins.
	for d in "$root"/sys/class/mtd/mtd*; do
		n=${d##*/mtd}
		case "$n" in "" | *[!0-9]*) continue ;; esac
		case "$(cat "$d/type" 2>/dev/null)" in
			nor | nand | mlc-nand) ;;
			*) continue ;;
		esac
		off=$(cat "$d/offset" 2>/dev/null)
		chip=-
		[ -e "$d/device" ] && chip=$(readlink -f "$d/device")
		case "${chip##*/}" in mtd[0-9]*) continue ;; esac
		printf '%s %s %s %s %s\n' "$n" "${chip:--}" "${off:--}" "$(cat "$d/size")" "$(cat "$d/name" 2>/dev/null)"
	done | sort -n | awk -v cmdline="$(cat "$root/proc/cmdline" 2>/dev/null)" '
		# memparse: decimal or 0x hex, then an optional k/m/g
		function num(s,   n, m, c, i) {
			m = 1
			c = tolower(substr(s, length(s)))
			if (c == "k") m = 1024; else if (c == "m") m = 1048576; else if (c == "g") m = 1073741824
			if (m > 1) s = substr(s, 1, length(s) - 1)
			n = 0
			if (tolower(substr(s, 1, 2)) == "0x") {
				for (i = 3; i <= length(s); i++)
					n = n * 16 + index("0123456789abcdef", tolower(substr(s, i, 1))) - 1
			} else n = s + 0
			return n * m
		}
		# Lay the partitions out the way the kernel does: each one starts
		# where the last ended unless it names an @offset. Every size is the
		# one sysfs reports, which is how a "-" remainder resolves; a size the
		# command line spells out must agree, or the mtdN-to-partition
		# pairing is not the one assumed and nothing here is trusted: off and
		# chip change only once all of it agrees.
		function rebuild(   t, nt, spec, devs, nd, j, parts, np, p, s, at, k, pos, dev, o, c) {
			spec = ""
			nt = split(cmdline, t, " ")
			for (j = 1; j <= nt; j++)
				if (index(t[j], "mtdparts=") == 1) spec = substr(t[j], 10)
			if (spec == "") return 0
			k = 0
			nd = split(spec, devs, ";")
			for (j = 1; j <= nd; j++) {
				dev = substr(devs[j], 1, index(devs[j], ":") - 1)
				np = split(substr(devs[j], index(devs[j], ":") + 1), parts, ",")
				pos = 0
				for (p = 1; p <= np; p++) {
					if (++k > NR) return 0
					s = parts[p]
					sub(/\(.*/, "", s)
					at = index(s, "@")
					if (at) { pos = num(substr(s, at + 1)); s = substr(s, 1, at - 1) }
					if (s != "-" && num(s) != size[k]) return 0
					o[k] = pos
					c[k] = dev
					pos += size[k]
				}
			}
			if (k != NR) return 0
			for (k = 1; k <= NR; k++) { off[k] = o[k]; chip[k] = c[k] }
			return 1
		}
		# The sum, with what "firmware" and the partitions it shares flash
		# with hold counted once. Numbered before kernel it holds everything
		# the kernel split from it, rootfs_data too; numbered after, it is the
		# alias the fixed layout has over kernel and rootfs.
		# Only when they fill it exactly: partitions that merely have these
		# names are flash of their own.
		function sum(   i, fw, k, r, d, inside, total) {
			for (i = 1; i <= NR; i++) {
				if (name[i] == "firmware" && !fw) fw = i
				if (name[i] == "kernel" && !k) k = i
				if (name[i] == "rootfs" && !r) r = i
				if (name[i] == "rootfs_data" && !d) d = i
			}
			if (fw && k && r) {
				i = size[k] + size[r]
				inside = i == size[fw] || k > fw && d > fw && i + size[d] == size[fw]
			}
			for (i = 1; i <= NR; i++) {
				if (inside && k < fw && i == fw) continue
				if (inside && k > fw && (i == k || i == r || i > fw && i == d)) continue
				total += size[i]
			}
			return total
		}
		{
			chip[NR] = $2; off[NR] = $3; size[NR] = $4; name[NR] = $5
			if ($3 != "-") hasoff = 1
			if ($2 == "-") nochip = 1
		}
		END {
			if (!NR) exit
			if ((!hasoff || nochip) && !rebuild()) {
				if (!hasoff) {
					print sum()
					exit
				}
				# Offsets, but no way to tell the chips apart: one chip.
			}
			# Beside partitions that have an offset, an entry without one is
			# the whole chip.
			if (hasoff) for (i = 1; i <= NR; i++) if (off[i] == "-") off[i] = 0
			for (i = 1; i <= NR; i++)
				if (off[i] + size[i] > end[chip[i]]) end[chip[i]] = off[i] + size[i]
			for (c in end) total += end[c]
			print total
		}'
}
