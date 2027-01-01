using Clc.Configuration;
using Clc.Deployment.AspNetCore;
using Clc.Logging;
using Clc.Melissa;
using Clc.PatronRegistration.Configuration;
using Clc.PatronRegistration.Data;
using Clc.PatronRegistration.Helpers;
using Clc.Polaris.Api;
using Clc.Polaris.Api.Configuration;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authentication.OpenIdConnect;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.Identity.Web;
using Clc.PatronRegistration.Administration;
using Clc.PatronRegistration.Web.Settings;
using Clc.PatronRegistration.Security;

namespace Clc.PatronRegistration.Web
{
    public class Program
    {
        private static readonly ClcApplication Application = ClcApplication.Standard("patron-registration");
        private const string MyAllowSpecificOrigins = "_myAllowSpecificOrigins";

        public static int Main(string[] args)
        {
            if (ClcConfigurationCommandLine.TryHandle(args, Application, out var exitCode) ||
                ClcDeploymentValidator.TryRun(args, ValidateDeployment, Console.Out, out exitCode))
            {
                return exitCode;
            }

            try
            {
                var builder = WebApplication.CreateBuilder(args);
                builder.AddClcConfiguration(Application);
                var paths = builder.GetClcApplicationPaths();
                if (ReadSettings(builder.Configuration, out var config) is { } diagnostic)
                {
                    Console.Error.WriteLine($"{diagnostic}. Check '{paths.ConfigurationFilePath}'.");
                    return 1;
                }

                builder.Logging.ClearProviders();
                builder.AddClcLogging(ConfigureLogging);

                ConfigureDataProtection(builder.Services, paths.KeysDirectory);
                ConfigureServices(builder, config!);
                using var app = builder.Build();
                ConfigureApplication(app);
                app.Run();
                return 0;
            }
            catch (ClcConfigurationException error)
            {
                Console.Error.WriteLine(error.Message);
            }
            catch (Exception error)
            {
                Console.Error.WriteLine($"Registration stopped ({error.GetType().Name}). Check application.json, logging, key access and organization/settings cache dependencies.");
            }

            return 1;
        }

        private static string? ValidateDeployment(DeploymentValidationRequest request)
        {
            try
            {
                var paths = ClcApplicationPaths.Resolve(Application);
                if (!string.Equals(request.ConfigurationPath, paths.ConfigurationFilePath, OperatingSystem.IsWindows() ? StringComparison.OrdinalIgnoreCase : StringComparison.Ordinal))
                {
                    return "Configuration.PathMismatch";
                }

                return ReadSettings(ClcConfigurationReader.LoadFromFile(Application.Id, request.ConfigurationPath), out _);
            }
            catch (ClcConfigurationException error)
            {
                return $"Configuration.{error.Reason}";
            }
        }

        internal static string? ReadSettings(IConfiguration configuration, out IRegistrationConfiguration? config)
        {
            config = null;
            if (configuration.AsEnumerable().Any(pair => pair.Value?.Contains("REPLACE_ME") == true))
            {
                return "Configuration.UnreplacedPlaceholder";
            }

            foreach (var key in new[] { "db_hostname", "db_name", "Clc:Database:Hostname", "Clc:ApplicationName", "AzureAd:ClientId", "Papi:Hostname", "Papi:AccessId", "Papi:AccessKey" })
            {
                if (string.IsNullOrWhiteSpace(configuration[key]))
                {
                    return key.Replace(':', '.') + ".Required";
                }
            }

            try
            {
                var admin = configuration.GetSection(SettingsAdministrationOptions.SectionName).Get<SettingsAdministrationOptions>();
                if (admin is not null && !SettingsAdministrationOptions.IsValidPreviewLinkLifetime(admin.PreviewLinkLifetimeHours))
                {
                    return "SettingsAdministration.InvalidPreviewLifetime";
                }

                config = configuration.Get<RegistrationConfiguration>();
                return config is null ? "Registration.MissingSettings" : null;
            }
            catch (InvalidOperationException)
            {
                return "Registration.InvalidSettings";
            }
        }

        internal static void ConfigureDataProtection(IServiceCollection services, string keysDirectory)
        {
            if (OperatingSystem.IsWindows())
            {
                services.AddDataProtection().SetApplicationName("clc-patron-registration")
                    .PersistKeysToFileSystem(new DirectoryInfo(keysDirectory)).ProtectKeysWithDpapi(protectToLocalMachine: true);
            }
        }

        internal static void ConfigureLogging(ClcLoggingOptions options)
        {
            options.LogLevels.TryAdd("Clc.PatronRegistration.Registration", LogLevel.Trace);
            // Only application diagnostics carry reviewed messages. Never render request paths, provider payloads or exception text.
            options.Layout = NLog.Layouts.Layout.FromMethod(entry =>
            {
                entry.Properties.TryGetValue("EventId", out var eventId);
                var message = entry.LoggerName.StartsWith("Clc.PatronRegistration.", StringComparison.Ordinal) ? entry.FormattedMessage : $"Event {eventId}";
                return $"{entry.TimeStamp:yyyy-MM-dd HH:mm:ss.ffff}|{entry.Level.Name.ToUpperInvariant()}|{entry.LoggerName}|{message}|{entry.Exception?.GetType().Name}";
            });
        }

        internal static void ConfigureServices(WebApplicationBuilder builder, IRegistrationConfiguration config)
        {
            builder.Services.AddClcDeployment();

            if (builder.Configuration["Logging:LogLevel:Microsoft.AspNetCore"] is null)
            {
                builder.Logging.AddFilter("Microsoft.AspNetCore", LogLevel.Warning);
            }

            builder.Services.AddSingleton(config);

            builder.Services.AddControllersWithViews();

            builder.Services.AddCors(options =>
            {
                options.AddPolicy(name: MyAllowSpecificOrigins,
                    policy =>
                    {
                        policy.WithOrigins(config.CorsAllowedOrigins)
                        .SetIsOriginAllowedToAllowWildcardSubdomains()
                        .AllowAnyHeader()
                        .AllowAnyMethod();
                    });
            });

            builder.Services
                .AddAuthentication(OpenIdConnectDefaults.AuthenticationScheme)
                .AddMicrosoftIdentityWebApp(builder.Configuration.GetSection("AzureAd"));

            builder.Services
                .AddSingleton(config.Papi)
                .AddSingleton<IPapiClient, PapiClient>();

            builder.Services
                .AddSingleton<IDbHelperSettings>(config)
                .AddSingleton<IDbHelper, DbHelper>();

            builder.Services.AddSingleton<ICache, MemoryCache>();
            builder.Services.AddOptions<SettingsAdministrationOptions>()
                .Bind(builder.Configuration.GetSection(SettingsAdministrationOptions.SectionName))
                .Validate(options => SettingsAdministrationOptions.IsValidPreviewLinkLifetime(options.PreviewLinkLifetimeHours),
                    $"PreviewLinkLifetimeHours must be from 1 through {SettingsAdministrationOptions.MaximumPreviewLinkLifetimeHours}.")
                .ValidateOnStart();
            builder.Services.AddSingleton<ISettingCatalog, SettingCatalog>();
            builder.Services.AddSingleton<IRegistrationFormAssetRepository, RegistrationFormAssetRepository>();
            builder.Services.AddSingleton<IRegistrationFormAssetAuthorization, RegistrationFormAssetAuthorization>();
            builder.Services.AddSingleton<IPreviewTokenService, PreviewTokenService>();
            builder.Services.AddSingleton<ISettingsAuthorizationService, SettingsAuthorizationService>();
            builder.Services.AddSingleton<ISettingsAdministrationRepository, SettingsAdministrationRepository>();
            builder.Services.AddSingleton<ISettingsCacheGenerationProvider>(service =>
                (ISettingsCacheGenerationProvider)service.GetRequiredService<ISettingsAdministrationRepository>());
            builder.Services.AddSingleton<ISettingsCacheInvalidator, SettingsCacheInvalidator>();
            builder.Services.AddSingleton<IPreviewBranchEligibilityService, PreviewBranchEligibilityService>();
            builder.Services.AddSingleton<IFormCodeAvailabilityService, FormCodeAvailabilityService>();
            builder.Services.AddScoped<IPreviewRequestContextAccessor, PreviewRequestContextAccessor>();
            builder.Services.AddScoped<ISettingsPageBrandingContextAccessor, SettingsPageBrandingContextAccessor>();
            builder.Services.AddScoped<IRequestSettingProviderResolver, RequestSettingProviderResolver>();
            builder.Services.AddScoped<IRegistrationScopeResolver, RegistrationScopeResolver>();
            builder.Services.AddSingleton<IPreviewContextResolver, PreviewContextResolver>();
            builder.Services.AddScoped<IEmailSenderFactory, EmailSenderFactory>();
            builder.Services.AddScoped<IMelissaClientFactory, MelissaClientFactory>();
            builder.Services.AddHostedService<SettingsCacheGenerationWorker>();
            builder.Services.AddHostedService<RegistrationFormAssetCleanupWorker>();

            builder.Services
                .AddSingleton<IHttpContextAccessor, HttpContextAccessor>()
                .AddScoped<ISettingProvider>(s => s.GetRequiredService<IRequestSettingProviderResolver>()
                    .Resolve(s.GetRequiredService<IHttpContextAccessor>().HttpContext!));

            builder.Services
                .AddScoped<IEmailSender>(s => RegistrationClientProvider.CreateEmail(s.GetRequiredService<ISettingProvider>(), s.GetRequiredService<IEmailSenderFactory>()))
                .AddScoped<IMelissaRestClient>(s => RegistrationClientProvider.CreateMelissa(s.GetRequiredService<ISettingProvider>(), s.GetRequiredService<IMelissaClientFactory>()));

            builder.Services.ConfigureApplicationCookie(o =>
            {
                o.AccessDeniedPath = "/Account/AccessDenied";
                o.LogoutPath = "/";
            });

            builder.Services.AddSingleton(x => builder.Configuration.GetSection("Clc").Get<AppSettings>()!);
            builder.Services.AddSingleton<IAuthorizationHandler, IsClcUserCheckHandler>();
            builder.Services.AddSingleton<IClaimsTransformation>(service =>
                new ClcAzureAdClaimsTransformer(service.GetRequiredService<AppSettings>()));
        }

        internal static void ConfigureApplication(WebApplication app)
        {
            app.UseClcDeploymentReadiness();

            if (!app.Environment.IsDevelopment())
            {
                app.UseExceptionHandler("/Error");
                // The default HSTS value is 30 days. You may want to change this for production scenarios, see https://aka.ms/aspnetcore-hsts.
                app.UseHsts();
            }

            HttpContextHelper.Configure(app.Services.GetRequiredService<IHttpContextAccessor>());
            CacheHelper.Configure(app.Services.GetRequiredService<ICache>());
            app.UseCors(MyAllowSpecificOrigins);
            app.UseHttpsRedirection();
            app.UseStaticFiles();
            app.UseRouting();
            app.UseMiddleware<PreviewRequestContextMiddleware>();
            app.UseAuthentication();
            app.UseAuthorization();

            app.MapControllers();

            app.MapControllerRoute(
                name: "history",
                pattern: "history/{action}/{id?}",
                defaults: new { controller = "History", action = "Index" });

            app.MapControllerRoute(
                name: "default",
                pattern: "{controller}/{action}/{orgId?}/{formCode?}",
                defaults: new { controller = "Registration", action = "Create" });

            app.MapControllerRoute(
                name: "create",
                pattern: "create/{orgId?}/{formCode?}",
                defaults: new { controller = "Registration", action = "Create" });

            app.Lifetime.ApplicationStarted.Register(app.MarkClcDeploymentReady);
        }
    }
}
