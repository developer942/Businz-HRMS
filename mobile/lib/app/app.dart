import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../core/config/app_config.dart';
import '../core/models/permission_matrix.dart';
import '../core/theme/app_theme.dart';
import '../core/theme/theme_controller.dart';
import '../core/widgets/adaptive_components.dart';
import '../core/widgets/apple_glass.dart';
import '../features/auth/application/auth_controller.dart';
import '../features/auth/presentation/login_screen.dart';
import '../features/auth/presentation/required_password_change_screen.dart';
import '../features/modules/presentation/module_catalog.dart';
import '../features/modules/presentation/module_list_screen.dart';
import '../features/shell/presentation/home_shell.dart';
import 'providers.dart';

class BusinzHrmsApp extends ConsumerWidget {
  const BusinzHrmsApp({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final themeMode = ref.watch(themeModeProvider);
    return MaterialApp.router(
      debugShowCheckedModeBanner: false,
      title: AppConfig.appName,
      theme: AppTheme.light(),
      darkTheme: AppTheme.dark(),
      themeMode: themeMode,
      routerConfig: _router,
      builder: (context, child) {
        final scaled = MediaQuery(
          data: MediaQuery.of(context).copyWith(
            textScaler: MediaQuery.textScalerOf(context).clamp(
              minScaleFactor: .85,
              maxScaleFactor: 1.35,
            ),
          ),
          child: child ?? const SizedBox.shrink(),
        );
        if (!AppConfig.isTestBuild) return scaled;
        return Column(
          children: [
            Material(
              color: const Color(0xFFB45309),
              child: SafeArea(
                bottom: false,
                child: Container(
                  width: double.infinity,
                  padding: const EdgeInsets.symmetric(
                    horizontal: 12,
                    vertical: 4,
                  ),
                  alignment: Alignment.center,
                  child: const Text(
                    'TEST BUILD · LOCAL STAGING SERVER',
                    key: ValueKey('app_test_build_banner'),
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(
                      color: Colors.white,
                      fontSize: 11,
                      fontWeight: FontWeight.w800,
                      letterSpacing: 0.9,
                    ),
                  ),
                ),
              ),
            ),
            Expanded(
              child: MediaQuery.removePadding(
                context: context,
                removeTop: true,
                child: scaled,
              ),
            ),
          ],
        );
      },
    );
  }
}

final _router = GoRouter(routes: [
  GoRoute(path: '/', builder: (_, __) => const _AuthGate()),
  GoRoute(
    path: '/module/:module',
    builder: (_, state) => _ProtectedModule(
      moduleKey: state.pathParameters['module'] ?? '',
    ),
  ),
]);

class _ProtectedModule extends ConsumerWidget {
  const _ProtectedModule({required this.moduleKey});
  final String moduleKey;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final auth = ref.watch(authControllerProvider);
    if (auth.isLoading) return const _LaunchScreen();
    if (auth.hasError) return LoginScreen(initialError: auth.error.toString());
    final user = auth.value;
    if (user == null) return const LoginScreen();
    if (user.mustChangePassword) return const RequiredPasswordChangeScreen();
    final permission = ref.watch(permissionProvider);
    final effectiveMatrix =
        permission.value ?? PermissionMatrix.fallback(user.role);
    final definition = definitionFor(moduleKey, user: user);
    final isPlanEnabled = user.hasModule(moduleKey);
    final isRoleAllowed =
        effectiveMatrix.canAccessModuleByRole(moduleKey, user);
    // Never show a lock screen in normal use when a module is turned off for the
    // company plan: immediately return the user smoothly to Home.
    if (!isPlanEnabled) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (!context.mounted) return;
        final router = GoRouter.maybeOf(context);
        if (router != null) {
          router.go('/');
        } else {
          Navigator.of(context).popUntil((route) => route.isFirst);
        }
      });
      return const Scaffold(body: SizedBox.shrink());
    }
    if (!isRoleAllowed) {
      return Scaffold(
        appBar: AppBar(title: Text(definition.title)),
        body: Center(
          child: Padding(
            padding: const EdgeInsets.all(32),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                Icon(
                  Icons.shield_outlined,
                  size: 46,
                  color: Theme.of(context).colorScheme.onSurfaceVariant,
                ),
                const SizedBox(height: 14),
                Text(
                  'Access restricted',
                  style: Theme.of(context).textTheme.titleMedium,
                ),
                const SizedBox(height: 6),
                Text(
                  'Your ${user.displayRoleLabel} role does not have permission to open ${definition.title}.',
                  textAlign: TextAlign.center,
                  style: Theme.of(context).textTheme.bodySmall,
                ),
                const SizedBox(height: 18),
                FilledButton.tonalIcon(
                  onPressed: () {
                    final router = GoRouter.maybeOf(context);
                    if (router != null) {
                      router.go('/');
                    } else {
                      Navigator.of(context).popUntil((route) => route.isFirst);
                    }
                  },
                  icon: const Icon(Icons.home_outlined, size: 18),
                  label: const Text('Go to Home'),
                ),
              ],
            ),
          ),
        ),
      );
    }
    return ModuleListScreen(moduleKey: moduleKey);
  }
}

class _AuthGate extends ConsumerWidget {
  const _AuthGate();

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final auth = ref.watch(authControllerProvider);
    return auth.when(
      loading: () => const _LaunchScreen(),
      error: (error, _) => LoginScreen(initialError: error.toString()),
      data: (user) => user == null
          ? const LoginScreen()
          : user.mustChangePassword
              ? const RequiredPasswordChangeScreen()
              : const HomeShell(),
    );
  }
}

class _LaunchScreen extends StatelessWidget {
  const _LaunchScreen();

  @override
  Widget build(BuildContext context) => Scaffold(
        body: BusinzGlassBackdrop(
          intensity: 1.2,
          child: SafeArea(
            child: Center(
              child: BusinzGlossCard(
                blur: true,
                blurSigma: 22,
                borderRadius: 28,
                padding:
                    const EdgeInsets.symmetric(horizontal: 34, vertical: 30),
                child: Column(mainAxisSize: MainAxisSize.min, children: [
                  const BusinzBrandMark(size: 76, padding: 10, radius: 22),
                  const SizedBox(height: 18),
                  Text(
                    AppConfig.appName,
                    style: Theme.of(context).textTheme.titleLarge?.copyWith(
                          fontWeight: FontWeight.w800,
                        ),
                  ),
                  const SizedBox(height: 6),
                  Text(
                    'Verifying secure session…',
                    style: Theme.of(context).textTheme.bodySmall,
                  ),
                  const SizedBox(height: 22),
                  const SizedBox.square(
                    dimension: 22,
                    child: CircularProgressIndicator(strokeWidth: 2.5),
                  ),
                ]),
              ),
            ),
          ),
        ),
      );
}
