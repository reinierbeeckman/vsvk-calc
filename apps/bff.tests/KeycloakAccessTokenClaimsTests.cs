using System.Text;
using Vsvk.Bff.Auth;
using Xunit;

namespace Vsvk.Bff.Tests;

public sealed class KeycloakAccessTokenClaimsTests
{
  [Theory]
  [InlineData(true, true)]
  [InlineData(false, false)]
  public void DevelopmentPermissionsApplyOnlyInDevelopment(bool development, bool expected)
  {
    var permissions = KeycloakAccessTokenClaims.GetPermissions(["default-roles-vsvk", "development"], development);
    Assert.Equal(expected, permissions.CanManageSettings);
    Assert.Equal(expected, permissions.CanViewSensitiveData);
  }

  [Fact]
  public void PermissionsRequireApplicationAccess()
  {
    var permissions = KeycloakAccessTokenClaims.GetPermissions(["development", "directie"], true);
    Assert.False(permissions.CanManageSettings);
    Assert.False(permissions.CanViewSensitiveData);
    Assert.False(permissions.CanEditPlanningRecords);
  }

  [Theory]
  [InlineData(true, "development", true)]
  [InlineData(false, "development", false)]
  [InlineData(true, "directie", false)]
  public void PlanningEditingRequiresDevelopmentRoleAndEnvironment(bool development, string role, bool expected)
  {
    var permissions = KeycloakAccessTokenClaims.GetPermissions(["default-roles-vsvk", role], development);
    Assert.Equal(expected, permissions.CanEditPlanningRecords);
  }

  [Theory]
  [InlineData(true, "planning", true)]
  [InlineData(false, "planning", true)]
  [InlineData(true, "directie", false)]
  [InlineData(true, "development", false)]
  public void Work_order_editing_requires_planning_role_in_every_environment(
    bool development, string role, bool expected)
  {
    var permissions = KeycloakAccessTokenClaims.GetPermissions(["default-roles-vsvk", role], development);
    Assert.Equal(expected, permissions.CanEditWorkOrders);
  }

  [Fact]
  public void GetRealmRoles_returns_roles_from_access_token()
  {
    var token = CreateToken("""{"realm_access":{"roles":["default-roles-vsvk","development"]}}""");

    var roles = KeycloakAccessTokenClaims.GetRealmRoles(token);

    Assert.Equal(new[] { "default-roles-vsvk", "development" }, roles);
  }

  [Fact]
  public void TeamPermissions_match_the_approved_role_matrix()
  {
    var permissions = KeycloakAccessTokenClaims.GetPermissions(
      ["default-roles-vsvk", "planning"], false);

    Assert.True(permissions.CanEditTeamAfwezigheid);
    Assert.True(permissions.CanViewTeamAfwezigheid);
    Assert.True(permissions.CanViewTeamCertificaten);
    Assert.False(permissions.CanEditTeamCertificaten);
    Assert.False(permissions.CanViewTeamLoon);
  }

  [Fact]
  public void HasApplicationAccess_returns_true_when_default_realm_role_is_present()
  {
    var token = CreateToken("""{"realm_access":{"roles":["default-roles-vsvk","development"]}}""");

    Assert.True(KeycloakAccessTokenClaims.HasApplicationAccess(token));
  }

  [Theory]
  [InlineData("""{"realm_access":{"roles":["development"]}}""")]
  [InlineData("""{"realm_access":{"roles":[]}}""")]
  public void HasApplicationAccess_returns_false_without_default_realm_role(string payload)
  {
    Assert.False(KeycloakAccessTokenClaims.HasApplicationAccess(CreateToken(payload)));
  }

  [Theory]
  [InlineData(null)]
  [InlineData("")]
  [InlineData("not-a-token")]
  [InlineData("header.%%%.signature")]
  public void GetRealmRoles_returns_empty_for_missing_or_malformed_tokens(string? token)
  {
    Assert.Empty(KeycloakAccessTokenClaims.GetRealmRoles(token));
  }

  private static string CreateToken(string payload)
  {
    var encodedPayload = Convert.ToBase64String(Encoding.UTF8.GetBytes(payload))
      .TrimEnd('=')
      .Replace('+', '-')
      .Replace('/', '_');

    return $"header.{encodedPayload}.signature";
  }
}
