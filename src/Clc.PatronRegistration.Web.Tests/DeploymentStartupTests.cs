using System.Net;
using System.Reflection;
using System.Text.Json;
using Clc.Configuration;
using Clc.Configuration.Testing;
using Clc.Deployment.AspNetCore;
using Clc.Logging;
using Clc.PatronRegistration.Configuration;
using Clc.PatronRegistration.Data;
using Clc.PatronRegistration.Helpers;
using Clc.PatronRegistration.Web;
using Clc.PatronRegistration.Web.Settings;
using Clc.Polaris.Api;
using Clc.Polaris.Api.Models;
using Clc.Rest.Models;
using Microsoft.AspNetCore.Authentication.OpenIdConnect;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.AspNetCore.TestHost;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using Moq;

namespace Clc.PatronRegistration.Tests;

[TestClass]
[DoNotParallelize]
public sealed class DeploymentStartupTests
{
    private readonly Mock<IPapiClient> papi = new(MockBehavior.Strict);
    private readonly Mock<IDbHelper> database = new(MockBehavior.Strict);
    private readonly Mock<IPreviewContextResolver> previews = new(MockBehavior.Strict);
    private readonly Mock<IEmailSenderFactory> email = new(MockBehavior.Strict);
    private readonly Mock<IMelissaClientFactory> melissa = new(MockBehavior.Strict);

    [TestMethod]
    public async Task CompiledIdentityControlsAnonymousReadinessAndLeavesMvcProtected()
    {
        var metadata = typeof(Program).Assembly.GetCustomAttributes<AssemblyMetadataAttribute>()
            .Where(attribute => attribute.Key.StartsWith("Clc."))
            .ToDictionary(attribute => attribute.Key, attribute => attribute.Value);
        var release = metadata["Clc.IdentityKind"] == "Release";
        if (release && string.IsNullOrEmpty(metadata["Clc.TargetId"]))
        {
            // Strictly bound beta and RC packages must fail before any cache or provider work.
            Assert.ThrowsException<InvalidOperationException>(() => BuildApplication());
            papi.VerifyNoOtherCalls();
            return;
        }

        await using var app = BuildApplication();
        Program.ConfigureApplication(app);
        await app.StartAsync();
        using var client = app.GetTestClient();
        client.BaseAddress = new Uri("https://site.test");
        using var probe = await client.GetAsync("http://site.test/health/ready");
        Assert.AreEqual(release ? HttpStatusCode.OK : HttpStatusCode.ServiceUnavailable, probe.StatusCode);
        Assert.IsTrue(probe.Headers.CacheControl.NoStore);
        Assert.IsFalse(probe.Headers.Contains("Set-Cookie"));
        using var json = JsonDocument.Parse(await probe.Content.ReadAsStringAsync());
        var body = json.RootElement;
        Assert.AreEqual(2, body.GetProperty("readinessContractVersion").GetInt32());
        Assert.AreEqual("patron-registration", body.GetProperty("applicationId").GetString());
        Assert.AreEqual("Production", body.GetProperty("runtimeEnvironment").GetString());
        Assert.AreEqual(release ? "ready" : "unavailable", body.GetProperty("status").GetString());
        if (release)
        {
            Assert.AreEqual(metadata["Clc.ReleaseId"], body.GetProperty("releaseId").GetString());
            Assert.AreEqual(metadata["Clc.SourceCommit"], body.GetProperty("sourceCommit").GetString());
            app.Services.GetRequiredService<DeploymentReadinessGate>().MarkUnavailable();
            Assert.AreEqual(HttpStatusCode.ServiceUnavailable, (await client.GetAsync("/health/ready")).StatusCode);
        }

        papi.Verify(service => service.OrganizationsGet(OrganizationType.All), Times.Once);
        database.Verify(service => service.GetAllSettings(), Times.Once);
        papi.VerifyNoOtherCalls();
        database.VerifyNoOtherCalls();
        previews.VerifyNoOtherCalls();
        email.VerifyNoOtherCalls();
        melissa.VerifyNoOtherCalls();

        var config = app.Services.GetRequiredService<IRegistrationConfiguration>();
        Assert.AreEqual("db.test", config.db_hostname);
        Assert.AreEqual("registration", config.db_name);
        Assert.AreEqual("https://papi.test", config.Papi.Hostname);
        Assert.AreEqual("ManageTest", app.Services.GetRequiredService<IOptions<SettingsAdministrationOptions>>().Value.RequiredRole);
        Assert.AreEqual(HttpStatusCode.TemporaryRedirect, (await client.GetAsync("http://site.test/create")).StatusCode);
        client.DefaultRequestHeaders.Add("Origin", "https://library.test");
        using var registration = await client.GetAsync("/create");
        Assert.AreEqual(HttpStatusCode.Redirect, registration.StatusCode);
        StringAssert.Contains(registration.Headers.Location.ToString(), "SelectLibrary");
        Assert.AreEqual("https://library.test", registration.Headers.GetValues("Access-Control-Allow-Origin").Single());
        StringAssert.Contains(await client.GetStringAsync(registration.Headers.Location), "Choose your library");

        using var settings = await client.GetAsync("/settings");
        Assert.AreEqual(HttpStatusCode.Redirect, settings.StatusCode);
        Assert.AreEqual("login.test", settings.Headers.Location.Host);
        using var invalidPreview = await client.GetAsync("/preview/invalid");
        Assert.AreEqual(HttpStatusCode.NotFound, invalidPreview.StatusCode);
        Assert.IsTrue(invalidPreview.Headers.CacheControl.NoStore);
        await app.StopAsync();
    }

    [TestMethod]
    public async Task CacheFailurePreventsStartup()
    {
        await using var app = BuildApplication();
        database.Setup(service => service.GetAllSettings()).Throws<InvalidOperationException>();
        Assert.ThrowsException<InvalidOperationException>(() => Program.ConfigureApplication(app));
        Assert.IsFalse(app.Lifetime.ApplicationStarted.IsCancellationRequested);
    }

    [TestMethod]
    public async Task InvalidPreviewLifetimePreventsStartup()
    {
        await using var app = BuildApplication("169");
        Program.ConfigureApplication(app);
        await Assert.ThrowsExceptionAsync<OptionsValidationException>(() => app.StartAsync());
        Assert.IsFalse(app.Lifetime.ApplicationStarted.IsCancellationRequested);
    }

    [TestMethod]
    public void PreflightBindsFileOnlySettingsWithoutProvidersAndHonorsPreviewLifetime()
    {
        var configuration = new ConfigurationManager();
        configuration.AddClcConfigurationForTesting(new Dictionary<string, string>
        {
            ["db_hostname"] = "db.test", ["db_name"] = "registration",
            ["Clc:Database:Hostname"] = "membership.test", ["Clc:ApplicationName"] = "Test",
            ["AzureAd:ClientId"] = "test-application", ["Papi:Hostname"] = "https://papi.test",
            ["Papi:AccessId"] = "fixture", ["Papi:AccessKey"] = "dummy",
            ["ForceKioskModeLocally"] = "true", ["CorsAllowedOrigins:0"] = "https://library.test"
        });

        Assert.IsNull(Program.ReadSettings(configuration, out var settings));
        Assert.IsTrue(settings.ForceKioskModeLocally);
        Assert.AreEqual("fixture", settings.Papi.AccessId);
        Assert.AreEqual("https://library.test", settings.CorsAllowedOrigins.Single());
        configuration["SettingsAdministration:PreviewLinkLifetimeHours"] = "169";
        Assert.AreEqual("SettingsAdministration.InvalidPreviewLifetime", Program.ReadSettings(configuration, out _));
        configuration["SettingsAdministration:PreviewLinkLifetimeHours"] = "private-invalid";
        Assert.AreEqual("Registration.InvalidSettings", Program.ReadSettings(configuration, out _));
        configuration["Papi:AccessKey"] = " ";
        Assert.AreEqual("Papi.AccessKey.Required", Program.ReadSettings(configuration, out _));
        configuration["Papi:AccessKey"] = "REPLACE_ME";
        Assert.AreEqual("Configuration.UnreplacedPlaceholder", Program.ReadSettings(configuration, out _));
    }

    [TestMethod]
    public async Task DailyFileKeepsSafeRegistrationDiagnosticsWithoutPreviewPathsOrProviderErrors()
    {
        var root = Directory.CreateTempSubdirectory();
        try
        {
            var builder = WebApplication.CreateBuilder();
            builder.Configuration.AddClcConfigurationForTesting(new Dictionary<string, string>());
            builder.Logging.ClearProviders();
            using (var logging = ClcLogging.CreateForDirectory(root.FullName, Program.ConfigureLogging))
            {
                builder.AddClcLogging(logging);
                await using var app = builder.Build();
                var factory = app.Services.GetRequiredService<ILoggerFactory>();
                factory.CreateLogger<Registration>().LogTrace("PAPI error code {Code}", -55);
                factory.CreateLogger<SettingsCacheInvalidator>().LogError(new InvalidOperationException("private-provider-body"), "Cache failure");
                factory.CreateLogger("Microsoft.AspNetCore.Hosting.Diagnostics").LogError(new EventId(77), "GET /preview/private-token");
            }

            var file = Directory.GetFiles(Path.Combine(root.FullName, "Logs"), "????-??-??.log").Single();
            var text = File.ReadAllText(file);
            StringAssert.Contains(text, "|TRACE|Clc.PatronRegistration.Registration|PAPI error code -55|");
            StringAssert.Contains(text, "|Cache failure|InvalidOperationException");
            StringAssert.Contains(text, "|Event 77|");
            Assert.IsFalse(text.Contains("private-"));
        }
        finally
        {
            root.Delete(true);
        }
    }

    [TestMethod]
    public void ExistingWindowsKeysAndDiscriminatorSurviveTheDirectoryChange()
    {
        var services = new ServiceCollection();
        var root = Directory.CreateTempSubdirectory();
        try
        {
            var keys = Path.Combine(root.FullName, "Keys");
            Program.ConfigureDataProtection(services, keys);
            if (!OperatingSystem.IsWindows())
            {
                Assert.AreEqual(0, services.Count);
                return;
            }

            // Use only a disposable key ring created under the pre-migration settings.
            var original = root.CreateSubdirectory("flat");
            var oldProvider = DataProtectionProvider.Create(original, builder =>
                builder.SetApplicationName("clc-patron-registration").ProtectKeysWithDpapi(protectToLocalMachine: true));
            var protectedValue = oldProvider.CreateProtector("migration-test").Protect("fixture");
            Directory.CreateDirectory(keys);
            foreach (var file in original.GetFiles("key-*.xml"))
            {
                file.CopyTo(Path.Combine(keys, file.Name));
            }

            using var provider = services.BuildServiceProvider();
            var protector = provider.GetRequiredService<IDataProtectionProvider>().CreateProtector("migration-test");
            Assert.AreEqual("fixture", protector.Unprotect(protectedValue));
            Assert.AreEqual("after", oldProvider.CreateProtector("migration-test").Unprotect(protector.Protect("after")));
        }
        finally
        {
            root.Delete(true);
        }
    }

    private WebApplication BuildApplication(string lifetime = "24")
    {
        var builder = WebApplication.CreateBuilder(new WebApplicationOptions
        {
            ApplicationName = typeof(Program).Assembly.GetName().Name,
            EnvironmentName = Environments.Production
        });
        builder.WebHost.UseTestServer();
        using var file = ClcConfigurationTesting.CreateJsonFile($$"""
            {
              "db_hostname": "db.test",
              "db_name": "registration",
              "Clc": { "Database": { "Hostname": "membership.test" }, "ApplicationName": "Test" },
              "Papi": { "Hostname": "https://papi.test", "AccessId": "fixture", "AccessKey": "dummy" },
              "SettingsAdministration": { "RequiredRole": "ManageTest", "PreviewLinkLifetimeHours": {{lifetime}} },
              "CorsAllowedOrigins": ["https://library.test"],
              "AzureAd": { "Instance": "https://login.test/", "TenantId": "organizations", "ClientId": "test-application" }
            }
            """);
        var snapshot = ClcConfigurationReader.LoadFromFile("patron-registration", file.FilePath);
        builder.Configuration["db_hostname"] = "ignored.test";
        builder.Configuration.AddClcConfigurationForTesting(snapshot.AsEnumerable().ToDictionary());
        // Exercise ValidateOnStart independently of the command-line preflight.
        Program.ConfigureServices(builder, builder.Configuration.Get<RegistrationConfiguration>());
        builder.Services.AddDataProtection().UseEphemeralDataProtectionProvider();
        builder.Services.AddHttpsRedirection(options => options.HttpsPort = 443);
        builder.Services.Configure<OpenIdConnectOptions>(OpenIdConnectDefaults.AuthenticationScheme, options =>
        {
            options.Configuration = new() { AuthorizationEndpoint = "https://login.test/authorize" };
        });

        papi.Setup(service => service.OrganizationsGet(OrganizationType.All)).Returns(new RestResponse<OrganizationsGetResult>
        {
            Data = new OrganizationsGetResult
            {
                OrganizationsGetRows = [new() { OrganizationID = 1, OrganizationCodeID = 1, Name = "System" }]
            }
        });
        database.Setup(service => service.GetAllSettings()).Returns([]);
        database.Setup(service => service.GetSelfRegistrationOrganizations(null)).Returns([]);
        database.Setup(service => service.GetSelfRegistrationLibraries(null)).Returns([]);
        previews.Setup(service => service.Resolve("invalid")).Returns((PreviewRequestContext)null);
        builder.Services.AddSingleton(papi.Object);
        builder.Services.AddSingleton(database.Object);
        builder.Services.AddSingleton(previews.Object);
        builder.Services.AddSingleton(email.Object);
        builder.Services.AddSingleton(melissa.Object);
        var repository = new Mock<ISettingsAdministrationRepository>();
        repository.As<ISettingsCacheGenerationProvider>();
        builder.Services.AddSingleton(repository.Object);
        builder.Services.AddSingleton(Mock.Of<IRegistrationFormAssetRepository>());
        return builder.Build();
    }
}
