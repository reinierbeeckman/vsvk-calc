using Vsvk.Api.Auth;
using Vsvk.Api.Db;

namespace Vsvk.Api.Services;

/// <summary>
/// Korte cache van de rechtenmatrix zodat niet elk verzoek de database raakt. Na een wijziging via deze
/// API-instantie wordt de cache direct geleegd; andere instanties zien de wijziging binnen <see cref="Ttl"/>.
/// </summary>
public sealed class PlanningRechtenCache(PlanningRechtenRepository repository)
{
  public static readonly TimeSpan Ttl = TimeSpan.FromSeconds(30);
  private readonly SemaphoreSlim gate = new(1, 1);
  private PlanningRechtenMatrix? matrix;
  private DateTimeOffset geladenOp;

  public async Task<PlanningRechtenMatrix> GetAsync(CancellationToken cancellationToken)
  {
    var huidig = Volatile.Read(ref matrix);
    if (huidig is not null && DateTimeOffset.UtcNow - geladenOp < Ttl) return huidig;
    await gate.WaitAsync(cancellationToken);
    try
    {
      huidig = matrix;
      if (huidig is not null && DateTimeOffset.UtcNow - geladenOp < Ttl) return huidig;
      huidig = await repository.GetMatrixAsync(cancellationToken);
      geladenOp = DateTimeOffset.UtcNow;
      Volatile.Write(ref matrix, huidig);
      return huidig;
    }
    finally
    {
      gate.Release();
    }
  }

  public void Invalidate() => Volatile.Write(ref matrix, null);
}
