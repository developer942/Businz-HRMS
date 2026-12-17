import 'dart:convert';
import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart' show ScrollCacheExtent;
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:image_picker/image_picker.dart';

import '../../../app/providers.dart';
import '../../../core/config/app_config.dart';
import '../../../core/theme/app_tokens.dart';
import '../../../core/theme/theme_controller.dart';
import '../../../core/widgets/adaptive_components.dart';
import '../../../core/widgets/apple_glass.dart';
import '../../auth/application/auth_controller.dart';

typedef ProfileAvatarPickerOverride = Future<({Uint8List bytes, String mimeType})?> Function(
  ImageSource source,
);

class ProfileSettingsScreen extends ConsumerStatefulWidget {
  const ProfileSettingsScreen({
    super.key,
    this.imagePickerOverride,
  });

  final ProfileAvatarPickerOverride? imagePickerOverride;

  @override
  ConsumerState<ProfileSettingsScreen> createState() =>
      _ProfileSettingsScreenState();
}

class _ProfileSettingsScreenState extends ConsumerState<ProfileSettingsScreen> {
  bool _uploadingAvatar = false;

  Future<void> _openAvatarPickerSheet(bool hasExistingPhoto) async {
    if (_uploadingAvatar) return;
    final action = await showModalBottomSheet<String>(
      context: context,
      useSafeArea: true,
      showDragHandle: true,
      builder: (sheetCtx) => Padding(
        padding: const EdgeInsets.fromLTRB(16, 4, 16, 20),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text(
              'Profile Photo',
              style: Theme.of(sheetCtx)
                  .textTheme
                  .titleLarge
                  ?.copyWith(fontWeight: FontWeight.w800),
            ),
            const SizedBox(height: 14),
            Row(
              children: [
                Expanded(
                  child: FilledButton.tonalIcon(
                    key: const Key('profile_avatar_camera_btn'),
                    onPressed: () => Navigator.pop(sheetCtx, 'camera'),
                    icon: const Icon(Icons.camera_alt_outlined, size: 18),
                    label: const Text('Camera'),
                  ),
                ),
                const SizedBox(width: 10),
                Expanded(
                  child: OutlinedButton.icon(
                    key: const Key('profile_avatar_gallery_btn'),
                    onPressed: () => Navigator.pop(sheetCtx, 'gallery'),
                    icon: const Icon(Icons.photo_library_outlined, size: 18),
                    label: const Text('Gallery'),
                  ),
                ),
              ],
            ),
            if (hasExistingPhoto) ...[
              const SizedBox(height: 10),
              TextButton.icon(
                key: const Key('profile_avatar_remove_btn'),
                style: TextButton.styleFrom(
                  foregroundColor: Theme.of(sheetCtx).colorScheme.error,
                ),
                onPressed: () => Navigator.pop(sheetCtx, 'remove'),
                icon: const Icon(Icons.delete_outline_rounded, size: 18),
                label: const Text('Remove Photo'),
              ),
            ],
          ],
        ),
      ),
    );
    if (!mounted || action == null) return;
    if (action == 'remove') {
      await _saveAvatar(null);
      return;
    }
    final source =
        action == 'camera' ? ImageSource.camera : ImageSource.gallery;
    await _pickAndUploadAvatar(source);
  }

  Future<void> _pickAndUploadAvatar(ImageSource source) async {
    try {
      Uint8List bytes;
      String mime = 'image/jpeg';
      if (widget.imagePickerOverride != null) {
        final picked = await widget.imagePickerOverride!(source);
        if (picked == null) return;
        bytes = picked.bytes;
        mime = picked.mimeType;
      } else {
        final picked = await ImagePicker().pickImage(
          source: source,
          maxWidth: 512,
          maxHeight: 512,
          imageQuality: 80,
        );
        if (picked == null) return;
        bytes = await picked.readAsBytes();
        final lower = picked.name.toLowerCase();
        if (lower.endsWith('.png')) {
          mime = 'image/png';
        } else if (lower.endsWith('.webp')) {
          mime = 'image/webp';
        }
      }
      if (bytes.length > 2 * 1024 * 1024) {
        if (!mounted) return;
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(
            content: Text('Photo is larger than 2 MB. Please pick a smaller image.'),
          ),
        );
        return;
      }
      final dataUri = 'data:$mime;base64,${base64Encode(bytes)}';
      await _saveAvatar(dataUri);
    } catch (err) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text('Could not pick photo: $err')),
      );
    }
  }

  Future<void> _saveAvatar(String? dataUri) async {
    setState(() => _uploadingAvatar = true);
    try {
      await ref.read(authControllerProvider.notifier).updateMyAvatar(dataUri);
      if (!mounted) return;
      ScaffoldMessenger.of(context)
        ..hideCurrentSnackBar()
        ..showSnackBar(
          SnackBar(
            content: Text(
              dataUri == null
                  ? 'Profile photo removed.'
                  : 'Profile photo updated.',
            ),
          ),
        );
    } catch (err) {
      if (!mounted) return;
      final clean = err.toString().replaceFirst('ApiException: ', '');
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(
            clean.isNotEmpty ? clean : 'Could not update profile photo.',
          ),
        ),
      );
    } finally {
      if (mounted) setState(() => _uploadingAvatar = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final user = ref.watch(authControllerProvider).value;
    if (user == null) {
      return const Center(child: CircularProgressIndicator());
    }
    final themeMode = ref.watch(themeModeProvider);
    final permissions = ref.watch(permissionProvider).value;
    final scheme = Theme.of(context).colorScheme;
    final hasPhoto = (user.avatarUrl ?? '').trim().isNotEmpty;

    final effectiveTheme =
        themeMode == ThemeMode.dark ? ThemeMode.dark : ThemeMode.light;

    return ListView(
      scrollCacheExtent: const ScrollCacheExtent.pixels(500),
      padding: const EdgeInsets.fromLTRB(16, 12, 16, 48),
      children: [
        // Identity Hero Card (Crisp Frosted Glass — no scroll-frame blur jank)
        BusinzGlossCard(
          blur: false,
          borderRadius: AppTokens.radiusCardLg,
          padding: const EdgeInsets.all(18),
          child: Column(
            children: [
              Row(
                children: [
                  GestureDetector(
                    key: const Key('profile_avatar_upload_btn'),
                    onTap: _uploadingAvatar
                        ? null
                        : () => _openAvatarPickerSheet(hasPhoto),
                    child: Stack(
                      clipBehavior: Clip.none,
                      children: [
                        Container(
                          padding: const EdgeInsets.all(2.5),
                          decoration: const BoxDecoration(
                            shape: BoxShape.circle,
                            gradient: LinearGradient(
                              colors: AppTokens.glossyBrandGradient,
                              begin: Alignment.topLeft,
                              end: Alignment.bottomRight,
                            ),
                          ),
                          child: _uploadingAvatar
                              ? CircleAvatar(
                                  radius: 29,
                                  backgroundColor: scheme.primaryContainer,
                                  child: const SizedBox.square(
                                    dimension: 22,
                                    child: CircularProgressIndicator(
                                      strokeWidth: 2.4,
                                    ),
                                  ),
                                )
                              : UserAvatarCircle(
                                  name: user.name,
                                  avatarUrl: user.avatarUrl,
                                  radius: 29,
                                  fontSize: 20,
                                ),
                        ),
                        Positioned(
                          right: -2,
                          bottom: -2,
                          child: Container(
                            width: 24,
                            height: 24,
                            decoration: BoxDecoration(
                              shape: BoxShape.circle,
                              color: scheme.surface,
                              border: Border.all(
                                color: scheme.primary,
                                width: 1.4,
                              ),
                              boxShadow: const [
                                BoxShadow(
                                  color: Color(0x1A000000),
                                  blurRadius: 4,
                                  offset: Offset(0, 1),
                                ),
                              ],
                            ),
                            child: Icon(
                              Icons.camera_alt_rounded,
                              size: 13,
                              color: scheme.primary,
                            ),
                          ),
                        ),
                      ],
                    ),
                  ),
                  const SizedBox(width: 14),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          user.name,
                          style: Theme.of(context)
                              .textTheme
                              .titleLarge
                              ?.copyWith(fontSize: 18),
                        ),
                        const SizedBox(height: 3),
                        Text(
                          user.displayRoleLabel,
                          style: TextStyle(
                            color: scheme.primary,
                            fontWeight: FontWeight.w700,
                            fontSize: 13,
                          ),
                        ),
                        if (user.employeeId.isNotEmpty)
                          Text(
                            user.employeeId,
                            style: Theme.of(context).textTheme.bodySmall,
                          ),
                        const SizedBox(height: 4),
                        InkWell(
                          onTap: _uploadingAvatar
                              ? null
                              : () => _openAvatarPickerSheet(hasPhoto),
                          borderRadius: BorderRadius.circular(6),
                          child: Text(
                            _uploadingAvatar
                                ? 'Uploading photo…'
                                : (hasPhoto ? 'Change photo' : 'Upload photo'),
                            style: TextStyle(
                              color: scheme.primary,
                              fontSize: 12.5,
                              fontWeight: FontWeight.w700,
                            ),
                          ),
                        ),
                      ],
                    ),
                  ),
                ],
              ),
              const SizedBox(height: 14),
              const Divider(),
              const SizedBox(height: 6),
              DetailKeyValueRow(
                label: 'Work Email',
                value: user.email,
                singleLineValue: true,
              ),
              DetailKeyValueRow(
                  label: 'Department', value: user.department ?? '—'),
              DetailKeyValueRow(
                  label: 'Designation', value: user.designation ?? user.role),
              DetailKeyValueRow(
                label: 'Access Scope',
                value: (permissions?.dataAccess ?? 'own').toUpperCase(),
              ),
            ],
          ),
        ),
        const SizedBox(height: 18),

        // Appearance Card (Light & Dark Only)
        const AppSectionHeader(title: 'Appearance'),
        const SizedBox(height: 10),
        BusinzGlossCard(
          borderRadius: AppTokens.radiusCard,
          padding: const EdgeInsets.all(16),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(
                'Theme Preference',
                style: Theme.of(context).textTheme.titleSmall,
              ),
              const SizedBox(height: 4),
              Text(
                'Switch cleanly between Light and Dark workspaces.',
                style: Theme.of(context).textTheme.bodySmall,
              ),
              const SizedBox(height: 12),
              AdaptiveSegmentedControl<ThemeMode>(
                values: const [
                  ThemeMode.light,
                  ThemeMode.dark,
                ],
                selected: effectiveTheme,
                labelBuilder: (mode) =>
                    mode == ThemeMode.dark ? 'Dark' : 'Light',
                onChanged: (mode) =>
                    ref.read(themeModeProvider.notifier).setMode(mode),
              ),
            ],
          ),
        ),
        const SizedBox(height: 18),

        // CEO Enterprise Settings & Policies (CEO Only)
        if (user.isCeo) ...[
          const AppSectionHeader(title: 'CEO Settings & Policies'),
          const SizedBox(height: 10),
          BusinzGlossCard(
            borderRadius: AppTokens.radiusCard,
            child: Material(
              type: MaterialType.transparency,
              borderRadius: BorderRadius.circular(AppTokens.radiusCard),
              clipBehavior: Clip.antiAlias,
              child: Column(
                children: [
                  for (final entry in const [
                    (
                      key: 'ceo_ot_management',
                      title: 'OT Management',
                      subtitle: 'Overtime policy, department rules & approvals',
                      icon: Icons.more_time_rounded,
                      pastel: AppTokens.pastelAmber,
                    ),
                    (
                      key: 'ceo_leave_settings',
                      title: 'Leave Management Settings',
                      subtitle: 'Leave policies, quotas & sandwich leave rule',
                      icon: Icons.event_note_outlined,
                      pastel: AppTokens.pastelLavender,
                    ),
                    (
                      key: 'ceo_payroll_settings',
                      title: 'Payroll Settings',
                      subtitle: 'Salary components, formulas, PF/ESIC & pay cycle',
                      icon: Icons.credit_card_outlined,
                      pastel: AppTokens.pastelMint,
                    ),
                    (
                      key: 'ceo_attendance_time',
                      title: 'Attendance & Time',
                      subtitle: 'Late policies, GPS geofence, week offs & shifts',
                      icon: Icons.access_time_filled_rounded,
                      pastel: AppTokens.pastelBlue,
                    ),
                  ]) ...[
                    ListTile(
                      leading: BusinzGlossIconBadge(
                        icon: entry.icon,
                        iconColor: AppTokens.brandPrimary,
                        tintColor: AppTokens.pastelFor(context, entry.pastel),
                        size: 38,
                        iconSize: 19,
                        radius: 11,
                      ),
                      title: Text(
                        entry.title,
                        style: const TextStyle(fontWeight: FontWeight.w700),
                      ),
                      subtitle: Text(
                        entry.subtitle,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                      ),
                      trailing: const Icon(Icons.chevron_right_rounded),
                      onTap: () => GoRouter.maybeOf(context)
                          ?.push('/module/${entry.key}'),
                    ),
                    if (entry.key != 'ceo_attendance_time')
                      const Divider(indent: 66, endIndent: 14),
                  ],
                ],
              ),
            ),
          ),
          const SizedBox(height: 18),
        ],

        // Security & Account (Server Environment removed)
        const AppSectionHeader(title: 'Security & Account'),
        const SizedBox(height: 10),
        BusinzGlossCard(
          borderRadius: AppTokens.radiusCard,
          child: Material(
            type: MaterialType.transparency,
            borderRadius: BorderRadius.circular(AppTokens.radiusCard),
            clipBehavior: Clip.antiAlias,
            child: Column(
              children: [
                ListTile(
                  leading: BusinzGlossIconBadge(
                    icon: Icons.lock_reset_rounded,
                    iconColor: scheme.primary,
                    tintColor: AppTokens.pastelFor(
                      context,
                      AppTokens.pastelBlue,
                    ),
                    size: 38,
                    iconSize: 19,
                    radius: 11,
                  ),
                  title: const Text(
                    'Change Password',
                    style: TextStyle(fontWeight: FontWeight.w700),
                  ),
                  subtitle: const Text('Update your HRMS login credentials'),
                  trailing: const Icon(Icons.chevron_right_rounded),
                  onTap: () => _openChangePasswordSheet(context, ref),
                ),
                const Divider(indent: 66, endIndent: 14),
                ListTile(
                  leading: BusinzGlossIconBadge(
                    icon: Icons.logout_rounded,
                    iconColor: scheme.error,
                    tintColor: AppTokens.pastelFor(
                      context,
                      AppTokens.pastelRose,
                    ),
                    size: 38,
                    iconSize: 19,
                    radius: 11,
                  ),
                  title: Text(
                    'Sign Out',
                    style: TextStyle(
                      color: scheme.error,
                      fontWeight: FontWeight.w700,
                    ),
                  ),
                  subtitle: const Text('Clear session tokens on this device'),
                  onTap: () async {
                    final ok = await showAdaptiveConfirmDialog(
                      context: context,
                      title: 'Sign out of BUSINZ HRMS?',
                      message:
                          'Your secure access tokens will be cleared from this device.',
                      confirmLabel: 'Sign Out',
                      destructive: true,
                    );
                    if (ok) {
                      ref.read(hrmsRepositoryProvider).invalidateCache();
                      await ref.read(authControllerProvider.notifier).logout();
                    }
                  },
                ),
              ],
            ),
          ),
        ),
        const SizedBox(height: 22),
        Center(
          child: Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              const BusinzBrandMark(size: 24, padding: 3, radius: 7),
              const SizedBox(width: 8),
              Flexible(
                child: Text(
                  '${AppConfig.appName} · Enterprise Mobile',
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: Theme.of(context).textTheme.bodySmall?.copyWith(
                        color: AppTokens.textMutedLight,
                      ),
                ),
              ),
            ],
          ),
        ),
      ],
    );
  }

  Future<void> _openChangePasswordSheet(
    BuildContext context,
    WidgetRef ref,
  ) async {
    final currentCtrl = TextEditingController();
    final newCtrl = TextEditingController();
    final confirmCtrl = TextEditingController();
    var working = false;
    String? error;

    await showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      builder: (context) => StatefulBuilder(
        builder: (context, setModalState) => Padding(
          padding: EdgeInsets.fromLTRB(
            20,
            8,
            20,
            MediaQuery.viewInsetsOf(context).bottom + 24,
          ),
          child: SingleChildScrollView(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Text(
                  'Change Password',
                  style: Theme.of(context).textTheme.titleLarge,
                ),
                const SizedBox(height: 16),
                TextField(
                  controller: currentCtrl,
                  obscureText: true,
                  decoration: const InputDecoration(
                    labelText: 'Current Password',
                    prefixIcon: Icon(Icons.lock_outline_rounded),
                  ),
                ),
                const SizedBox(height: 12),
                TextField(
                  controller: newCtrl,
                  obscureText: true,
                  decoration: const InputDecoration(
                    labelText: 'New Password (min 8 characters)',
                    prefixIcon: Icon(Icons.password_rounded),
                  ),
                ),
                const SizedBox(height: 12),
                TextField(
                  controller: confirmCtrl,
                  obscureText: true,
                  decoration: const InputDecoration(
                    labelText: 'Confirm New Password',
                    prefixIcon: Icon(Icons.check_circle_outline_rounded),
                  ),
                ),
                if (error != null) ...[
                  const SizedBox(height: 10),
                  Text(
                    error!,
                    style:
                        TextStyle(color: Theme.of(context).colorScheme.error),
                  ),
                ],
                const SizedBox(height: 18),
                FilledButton(
                  onPressed: working
                      ? null
                      : () async {
                          if (currentCtrl.text.isEmpty) {
                            setModalState(
                                () => error = 'Enter your current password.');
                            return;
                          }
                          if (newCtrl.text.length < 8) {
                            setModalState(() => error =
                                'New password must be at least 8 characters.');
                            return;
                          }
                          if (newCtrl.text != confirmCtrl.text) {
                            setModalState(
                                () => error = 'Passwords do not match.');
                            return;
                          }
                          setModalState(() {
                            working = true;
                            error = null;
                          });
                          try {
                            await ref
                                .read(authControllerProvider.notifier)
                                .changePassword(currentCtrl.text, newCtrl.text);
                            if (!context.mounted) return;
                            Navigator.pop(context);
                            ScaffoldMessenger.of(context).showSnackBar(
                              const SnackBar(
                                content: Text('Password updated successfully.'),
                              ),
                            );
                          } catch (err) {
                            if (context.mounted) {
                              setModalState(() => error = err.toString());
                            }
                          } finally {
                            if (context.mounted) {
                              setModalState(() => working = false);
                            }
                          }
                        },
                  child: Text(working ? 'Updating…' : 'Update Password'),
                ),
              ],
            ),
          ),
        ),
      ),
    );
    currentCtrl.dispose();
    newCtrl.dispose();
    confirmCtrl.dispose();
  }
}
